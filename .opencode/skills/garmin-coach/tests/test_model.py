import json

from conftest import FIXTURES
from garmin_coach.model import (
    find_day,
    find_week,
    format_duration,
    format_pace,
    mps_to_sec_per_km,
    normalize_plan,
)


def load_plan():
    raw = json.loads((FIXTURES / "plan_fbt.json").read_text(encoding="utf-8"))
    events = json.loads((FIXTURES / "events_plan.json").read_text(encoding="utf-8"))
    details = {}
    for name in ("workout_base.json", "workout_sprint.json", "workout_strength.json"):
        payload = json.loads((FIXTURES / name).read_text(encoding="utf-8"))
        details[payload["workoutUuid"]] = payload
    return normalize_plan(raw, events, details, fetched_at="2026-12-01T06:00:00")


def test_pace_conversion():
    assert round(mps_to_sec_per_km(3.138), 1) == 318.7
    assert format_pace(318.7) == "5:19"
    assert format_pace(360.1) == "6:00"
    assert format_duration(2940) == "49:00"
    assert format_duration(45) == "45s"


def test_plan_metadata_and_goal():
    plan = load_plan()
    meta = plan["plan"]
    assert meta["name"] == "半马129 计划"
    assert meta["id"] == 1131268
    assert meta["goal"]["time_sec"] == 5370
    assert meta["goal"]["time_label"] == "1:29:30"
    assert meta["goal"]["distance_km"] == 21.1
    assert meta["goal"]["pace_label"] == "4:15"
    assert meta["current_phase"]["phase"] == "BUILD"


def test_plan_days_and_rest_days():
    plan = load_plan()
    dates = [day["date"] for day in plan["days"]]
    assert dates == [
        "2026-11-30",
        "2026-12-01",
        "2026-12-02",
        "2026-12-03",
        "2026-12-04",
        "2026-12-05",
        "2026-12-06",
    ]
    rest = find_day(plan, "2026-11-30")
    assert rest["rest_day"] is True
    assert rest["workouts"][0]["name"] == "休息"


def test_base_workout_normalization():
    plan = load_plan()
    day = find_day(plan, "2026-12-01")
    names = [w["name"] for w in day["workouts"]]
    assert names == ["跑前激活1", "基础训练"]
    base = [w for w in day["workouts"] if w["name"] == "基础训练"][0]
    assert base["sport"] == "running"
    assert base["target"]["label"] == "5:19–6:00/km"
    assert base["target"]["fast_sec_per_km"] == 318.7
    assert base["target"]["slow_sec_per_km"] == 360.1
    assert base["duration_label"] == "49:00"
    assert base["projected_distance_km"] == 8.66
    assert base["phrase"] == "TRAINING_READINESS_BASE"
    assert base["is_quality"] is False


def test_sprint_workout_normalization():
    plan = load_plan()
    sprint = [w for w in find_day(plan, "2026-12-03")["workouts"] if w["name"] == "冲刺训练"][0]
    assert sprint["is_quality"] is True
    assert sprint["target"]["label"] == "2:44–3:10/km"
    repeat = [s for s in sprint["steps"] if s["kind"] == "repeat"][0]
    assert repeat["iterations"] == 7
    assert repeat["duration_sec"] == 7 * (10 + 180)
    # Rest steps must not inherit the sprint pace fallback.
    assert sprint["projected_distance_km"] == 4.82


def test_strength_workout_normalization():
    plan = load_plan()
    strength = [w for w in find_day(plan, "2026-12-01")["workouts"] if w["name"] == "跑前激活1"][0]
    assert strength["is_strength"] is True
    assert strength["projected_distance_km"] == 0
    assert "弓步抬膝" in strength["summary"]
    assert "3 ×" in strength["summary"]


def test_week_stats():
    plan = load_plan()
    week = find_week(plan, "2026-12-01")
    assert week["week_index"] == 5
    assert week["phase"] == "BUILD"
    assert week["running_sessions"] == 5
    assert week["strength_sessions"] == 2
    assert week["quality_sessions"] == 1
    assert week["long_runs"] == 1
    assert week["rest_days"] == 2
    assert week["running_km"] == 37.12


# ------------------------------------------ label drift (P1 v2.3)
def test_lactate_threshold_is_classified_as_quality():
    """Garmin renamed THRESHOLD -> LACTATE_THRESHOLD on 2026-12-14.

    A missing label is not cosmetic: `is_quality` silently became False, so the
    gate 72 h buffer and the 10-day spacing rule both stopped firing on the
    exact week they were needed.
    """
    from garmin_coach.model import QUALITY_EFFECTS, QUALITY_PHRASES, normalize_workout

    assert "LACTATE_THRESHOLD" in QUALITY_EFFECTS
    assert "LACTATE_THRESHOLD" in QUALITY_PHRASES

    payload = json.loads(
        (FIXTURES / "workout_lactate_threshold.json").read_text(encoding="utf-8")
    )
    normalized = normalize_workout(payload, payload)
    assert normalized["is_quality"] is True
    assert normalized["effect_label"] == "乳酸阈值"
    assert normalized["phrase_label"] == "乳酸阈值"
    # The real session is 15:00 @ 4:23-4:44/km inside a 35:00 run.
    assert normalized["steps"][1]["duration_sec"] == 900
    assert normalized["projected_distance_km"] > 6.0


def test_every_effect_in_fixtures_is_labelled():
    """Guard against the next silent rename: an unlabelled effect is a bug.

    Scans the fixtures (which ship with the repo, so CI actually exercises this)
    rather than the local cache, which is machine-specific.
    """
    from garmin_coach.model import EFFECT_LABELS, PHRASE_LABELS

    effects, phrases = set(), set()

    def walk(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "trainingEffectLabel" and isinstance(value, str):
                    effects.add(value)
                elif key == "workoutPhrase" and isinstance(value, str):
                    phrases.add(value)
                else:
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    files = 0
    for path in FIXTURES.glob("*.json"):
        files += 1
        walk(json.loads(path.read_text(encoding="utf-8")))
    assert files > 0

    unknown_effects = effects - set(EFFECT_LABELS) - {"INVALID"}
    assert not unknown_effects, "unlabelled effects: %s" % sorted(unknown_effects)
    unknown_phrases = {
        p for p in phrases if p and not p.startswith(("STRENGTH_", "EASY_WEEK_LOAD_"))
    } - set(PHRASE_LABELS)
    assert not unknown_phrases, "unlabelled phrases: %s" % sorted(unknown_phrases)
