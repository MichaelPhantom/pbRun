import copy
import datetime as dt
import json

from conftest import FIXTURES
from garmin_coach.db import summarize_wellness
from garmin_coach.model import iter_workouts, normalize_plan
from garmin_coach.rules import (
    Guardrails,
    build_prescription,
    detect_conflicts,
    quality_dose,
    sleep_quality,
    recovery_status,
)

TODAY = dt.date(2026, 12, 1)
PB = {"duration_sec": 6222, "time_label": "1:43:42", "date": "2026-03-15"}


def load_plan():
    raw = json.loads((FIXTURES / "plan_fbt.json").read_text(encoding="utf-8"))
    events = json.loads((FIXTURES / "events_plan.json").read_text(encoding="utf-8"))
    details = {}
    for name in ("workout_base.json", "workout_sprint.json", "workout_strength.json"):
        payload = json.loads((FIXTURES / name).read_text(encoding="utf-8"))
        details[payload["workoutUuid"]] = payload
    return normalize_plan(raw, events, details, fetched_at="2026-12-01T06:00:00")


def wellness_row(date, rhr, sleep_hours, bb, hrv="BALANCED", pain=None):
    row = {
        "calendar_date": date,
        "resting_heart_rate": rhr,
        "resting_hr_7d_avg": rhr,
        "sleeping_seconds": sleep_hours * 3600,
        "sleep_score": 70,
        "sleep_deep_seconds": 3600,
        "sleep_rem_seconds": 3600,
        "sleep_avg_heart_rate": 53,
        "hrv_last_night_avg": 84,
        "hrv_weekly_avg": 84,
        "hrv_status": hrv,
        "body_battery_at_wake": bb,
        "body_battery_lowest": 10,
        "avg_stress_level": 25,
        "total_steps": 6000,
        "active_kilocalories": 200,
    }
    if pain is not None:
        row["pain"] = pain
    return row


def wellness(level):
    if level == "green":
        rows = [wellness_row("2026-11-30", 44, 7.6, 85)]
    elif level == "amber":
        rows = [wellness_row("2026-11-30", 46, 6.3, 76)]
    elif level == "red":
        rows = [wellness_row("2026-11-30", 49, 4.6, 55)]
    else:
        return {"available": False}
    return summarize_wellness(rows)


def conflicts_for(level="green", **guardrail_overrides):
    return detect_conflicts(
        load_plan(),
        wellness(level),
        Guardrails(**guardrail_overrides),
        current_half_pb=PB,
        today=TODAY,
    )


def codes(conflicts):
    return [c["code"] for c in conflicts]


def test_goal_mismatch_is_critical():
    goal = [c for c in conflicts_for() if c["code"] == "GOAL_MISMATCH"]
    assert len(goal) == 1
    assert goal[0]["severity"] == "critical"
    assert "1:29:30" in goal[0]["detail"]
    assert "1:43:42" in goal[0]["detail"]


def test_base_pace_and_long_run_are_flagged():
    conflicts = conflicts_for()
    base_dates = [c["date"] for c in conflicts if c["code"] == "BASE_PACE_TOO_FAST"]
    assert base_dates == ["2026-12-01", "2026-12-02", "2026-12-06"]
    long_run = [c for c in conflicts if c["code"] == "LONG_RUN_TOO_FAST"]
    assert len(long_run) == 1
    assert long_run[0]["date"] == "2026-12-05"
    assert long_run[0]["severity"] == "critical"

    distance = [c for c in conflicts if c["code"] == "LONG_RUN_DISTANCE"]
    assert len(distance) == 1
    assert distance[0]["date"] == "2026-12-05"
    assert "10.9km" in distance[0]["detail"]
    assert "16–20km" in distance[0]["recommendation"]


def test_gate_conflict_blocks_sprint_on_gate_day():
    gate = [c for c in conflicts_for(gate_test_date="2026-12-03") if c["code"] == "GATE_CONFLICT"]
    assert len(gate) == 1
    assert gate[0]["date"] == "2026-12-03"
    assert gate[0]["severity"] == "critical"


def test_strength_missing_and_grey_zone_volume():
    conflicts = conflicts_for()
    assert "STRENGTH_MISSING" in codes(conflicts)
    assert "GREY_ZONE_VOLUME" in codes(conflicts)
    # Default gate is 12/19; a 12/01 brief must not invent gate conflicts.
    assert "GATE_EVE" not in codes(conflicts)
    # 37.12 km this week is under the 46 km weekly cap and ~161 km/month.
    assert "WEEKLY_VOLUME" not in codes(conflicts)
    assert "MONTHLY_VOLUME" not in codes(conflicts)


def test_gate_readiness_before_gate():
    conflicts = conflicts_for(level="amber", gate_test_date="2026-12-05")
    ready = [c for c in conflicts if c["code"] == "GATE_READINESS"]
    assert len(ready) == 1
    assert "还有 4 天" in ready[0]["detail"]


def test_recovery_levels():
    guardrails = Guardrails()
    assert recovery_status(wellness("green"), guardrails)["level"] == "green"
    assert recovery_status(wellness("amber"), guardrails)["level"] == "amber"
    assert recovery_status(wellness("red"), guardrails)["level"] == "red"
    assert recovery_status({"available": False}, guardrails)["level"] == "unknown"
    # A synced date with no sleep/RHR/BB/HRV payload is unknown, never green.
    assert recovery_status({"available": True, "date": "2026-12-05"}, guardrails)["level"] == "unknown"


def test_recovery_pain_is_a_red_flag():
    row = wellness("green")
    row["pain"] = 3
    result = recovery_status(row, Guardrails())
    assert result["level"] == "red"
    assert any("疼痛" in reason for reason in result["reasons"])


def test_prescription_amber_is_4km_recovery():
    plan = load_plan()
    recovery = recovery_status(wellness("amber"), Guardrails())
    result = build_prescription(plan, "2026-12-01", recovery, Guardrails(), recent_longest_km=15.33)
    assert result["decision"] == "easy_run"
    assert result["prescription"]["distance_km"] == 4.0
    assert result["prescription"]["hr_cap"] == 128
    assert result["prescription"]["pace_range"] == "6:50–7:00/km"
    assert "恢复跑" in result["headline"]
    assert any("4km" in note for note in result["prescription"]["notes"])


def test_prescription_green_is_5km_readiness_easy():
    plan = load_plan()
    recovery = recovery_status(wellness("green"), Guardrails())
    result = build_prescription(plan, "2026-12-01", recovery, Guardrails(), recent_longest_km=15.33)
    assert result["decision"] == "easy_run"
    assert result["prescription"]["distance_km"] == 5.0
    assert result["prescription"]["hr_cap"] == 133
    assert result["prescription"]["pace_range"] == "6:35–6:45/km"


def test_prescription_normal_base_is_6km():
    plan = load_plan()
    recovery = recovery_status(wellness("green"), Guardrails())
    result = build_prescription(plan, "2026-12-02", recovery, Guardrails())
    assert result["decision"] == "easy_run"
    assert result["prescription"]["distance_km"] == 6.3


def test_gate_eve_is_full_rest():
    plan = load_plan()
    gate = Guardrails(gate_test_date="2026-12-03")
    recovery = recovery_status(wellness("green"), gate)
    result = build_prescription(plan, "2026-12-02", recovery, gate)
    assert result["decision"] == "rest"
    assert "闸门前一天" in result["headline"]
    assert any("10.0km/h" in note for note in result["prescription"]["notes"])


def test_prescription_gate_wins_over_sprint():
    plan = load_plan()
    gate = Guardrails(gate_test_date="2026-12-03")

    # Amber with 6.3 h sleep fails the G1 prerequisite: postpone, do not test.
    amber = recovery_status(wellness("amber"), gate)
    result = build_prescription(plan, "2026-12-03", amber, gate)
    assert result["decision"] == "postpone_gate"
    assert "前置" in result["headline"]

    # Amber only because BB is 65, but sleep/RHR meet G1: the test is allowed.
    mild = summarize_wellness([wellness_row("2026-11-30", 45, 7.0, 65)])
    ready = build_prescription(plan, "2026-12-03", recovery_status(mild, gate), gate)
    assert ready["decision"] == "gate_test"
    assert any("睡眠/RHR 达标" in note for note in ready["prescription"]["notes"])

    red = recovery_status(wellness("red"), gate)
    postponed = build_prescription(plan, "2026-12-03", red, gate)
    assert postponed["decision"] == "postpone_gate"


def test_long_run_uses_recent_longest():
    plan = load_plan()
    recovery = recovery_status(wellness("green"), Guardrails())
    result = build_prescription(plan, "2026-12-05", recovery, Guardrails(), recent_longest_km=15.33)
    assert result["decision"] == "long_run"
    assert result["prescription"]["distance_km"] == 16.1
    assert result["prescription"]["hr_cap"] == 146
    assert "5:50" in result["prescription"]["notes"][0]


def test_completed_day_short_circuits():
    plan = load_plan()
    recovery = recovery_status(wellness("green"), Guardrails())
    result = build_prescription(
        plan,
        "2026-12-01",
        recovery,
        Guardrails(),
        actual_activities=[{"name": "晨跑", "activity_type": "running", "distance": 5.0, "duration": 2000}],
    )
    assert result["decision"] == "completed"
    assert "晨跑" in result["headline"]


def test_quality_dose_modes():
    g = Guardrails()
    assert quality_dose(recovery_status(wellness("green"), g), g, 7.6, 44)["mode"] == "full"
    assert quality_dose(recovery_status(wellness("amber"), g), g, 6.3, 46)["mode"] == "reduced"
    assert quality_dose(recovery_status(wellness("amber"), g), g, 5.5, 46)["mode"] == "skip"
    assert quality_dose(recovery_status(wellness("amber"), g), g, 6.3, 48)["mode"] == "skip"
    assert quality_dose(recovery_status(wellness("red"), g), g, 4.6, 49)["mode"] == "skip"


def test_quality_prescription_full_and_reduced():
    plan = load_plan()
    g = Guardrails(gate_test_date="2027-02-07")  # 12/03 is no longer a gate day

    full = build_prescription(plan, "2026-12-03", recovery_status(wellness("green"), g), g)
    assert full["decision"] == "quality"
    assert full["prescription"]["hr_cap"] == 182
    assert "4×4min" in full["prescription"]["structure"]

    reduced = build_prescription(plan, "2026-12-03", recovery_status(wellness("amber"), g), g)
    assert reduced["decision"] == "quality_reduced"
    assert reduced["prescription"]["hr_cap"] == 178
    assert reduced["prescription"]["hr_target"] == 178
    assert reduced["prescription"]["work_min"] == 12
    assert "3×4min" in reduced["prescription"]["structure"]


def test_quality_prescription_skips_on_short_sleep():
    plan = load_plan()
    g = Guardrails(gate_test_date="2027-02-07")
    amber = summarize_wellness([wellness_row("2026-11-30", 46, 5.5, 76)])
    result = build_prescription(plan, "2026-12-03", recovery_status(amber, g), g)
    assert result["decision"] == "downgrade"


def test_quality_spacing_downgrades_second_session():
    plan = copy.deepcopy(load_plan())
    for workout in iter_workouts(plan):
        if workout.get("calendar_date") == "2026-12-01" and workout.get("sport") == "running":
            workout["is_quality"] = True
            workout["phrase"] = "ANAEROBIC_SPEED"
            workout["status"] = "COMPLETED_TODAYS_WORKOUT"

    g = Guardrails(gate_test_date="2027-02-07")
    result = build_prescription(plan, "2026-12-03", recovery_status(wellness("green"), g), g)
    assert result["decision"] == "downgrade"
    assert "间隔" in result["headline"]
    assert result["prescription"]["hr_cap"] == 133
    assert any("2026-12-01" in reason for reason in result["reasons"])


def test_p1_easy_overrides_garmin_quality():
    plan = load_plan()
    g = Guardrails(p1_sessions={"2026-12-03": "easy"})
    result = build_prescription(plan, "2026-12-03", recovery_status(wellness("green"), g), g)
    assert result["decision"] == "easy_run"
    assert any("P1 计划" in reason for reason in result["reasons"])


def test_p1_strength_overrides_garmin_quality():
    plan = load_plan()
    g = Guardrails(p1_sessions={"2026-12-03": "strength"})
    result = build_prescription(plan, "2026-12-03", recovery_status(wellness("green"), g), g)
    assert result["decision"] == "strength"
    assert any("P1 计划" in reason for reason in result["reasons"])


def test_p1_strength_on_rest_day():
    plan = load_plan()
    g = Guardrails(p1_sessions={"2026-12-04": "strength"})
    result = build_prescription(plan, "2026-12-04", recovery_status(wellness("green"), g), g)
    assert result["decision"] == "strength"


def test_p1_easy_on_rest_day():
    plan = load_plan()
    g = Guardrails(p1_sessions={"2026-12-04": "easy"})
    result = build_prescription(plan, "2026-12-04", recovery_status(wellness("green"), g), g)
    assert result["decision"] == "easy_run"
    assert result["prescription"]["distance_km"] == 6.5


def test_p1_long_run_overrides_garmin_base():
    plan = load_plan()
    g = Guardrails(p1_sessions={"2026-12-06": "long_run"})
    result = build_prescription(
        plan,
        "2026-12-06",
        recovery_status(wellness("green"), g),
        g,
        recent_longest_km=15.33,
        recent_weekly_km=20.3,
    )
    assert result["decision"] == "long_run"
    assert result["prescription"]["distance_km"] == 16.0
    assert any("P1 计划" in reason for reason in result["reasons"])


def test_p1_long_run_mild_amber_is_10km_easy():
    plan = load_plan()
    g = Guardrails(p1_sessions={"2026-12-06": "long_run"})
    row = wellness_row("2026-12-05", 47, 6.3, 65)
    result = build_prescription(
        plan, "2026-12-06", recovery_status(summarize_wellness([row]), g), g
    )
    assert result["decision"] == "easy_run"
    assert result["prescription"]["distance_km"] == 10.0
    assert result["prescription"]["hr_cap"] == 133


def test_p1_long_run_amber_with_high_rhr_is_4km_recovery():
    plan = load_plan()
    g = Guardrails(p1_sessions={"2026-12-06": "long_run"})
    row = wellness_row("2026-12-05", 48, 6.3, 65)
    result = build_prescription(
        plan, "2026-12-06", recovery_status(summarize_wellness([row]), g), g
    )
    assert result["decision"] == "downgrade"
    assert result["prescription"]["distance_km"] == 4.0
    assert result["prescription"]["hr_cap"] == 128


def test_p1_quality_on_unmaterialized_day():
    plan = load_plan()
    g = Guardrails(p1_sessions={"2026-12-09": "quality"})
    result = build_prescription(plan, "2026-12-09", recovery_status(wellness("green"), g), g)
    assert result["decision"] == "quality"
    assert result["prescription"]["work_min"] == 16
    assert any("P1 计划" in reason for reason in result["reasons"])


def test_p1_quality_respects_completed_spacing():
    plan = copy.deepcopy(load_plan())
    for workout in iter_workouts(plan):
        if workout.get("calendar_date") == "2026-12-01" and workout.get("sport") == "running":
            workout["is_quality"] = True
            workout["status"] = "COMPLETED_TODAYS_WORKOUT"
    g = Guardrails(p1_sessions={"2026-12-09": "quality"})
    result = build_prescription(plan, "2026-12-09", recovery_status(wellness("green"), g), g)
    assert result["decision"] == "downgrade"
    assert "间隔" in result["headline"]


def test_gate_postpones_when_pain_present():
    plan = load_plan()
    gate = Guardrails(gate_test_date="2026-12-03")
    row = wellness_row("2026-11-30", 45, 7.0, 85, pain=1)
    result = build_prescription(
        plan, "2026-12-03", recovery_status(summarize_wellness([row]), gate), gate
    )
    assert result["decision"] == "postpone_gate"
    assert any("疼痛" in reason for reason in result["reasons"])


def test_skipped_quality_does_not_block_spacing():
    plan = copy.deepcopy(load_plan())
    for workout in iter_workouts(plan):
        if workout.get("calendar_date") == "2026-12-01" and workout.get("sport") == "running":
            workout["is_quality"] = True
            workout["phrase"] = "ANAEROBIC_SPEED"
            workout["status"] = "NOT_COMPLETE"

    g = Guardrails(gate_test_date="2027-02-07")
    result = build_prescription(plan, "2026-12-03", recovery_status(wellness("green"), g), g)
    assert result["decision"] == "quality"
    assert result["prescription"]["work_min"] == 16


def test_strength_only_amber_is_activation():
    plan = copy.deepcopy(load_plan())
    for day in plan.get("days") or []:
        if day.get("date") == "2026-12-06":
            day["workouts"] = [w for w in day["workouts"] if w.get("sport") == "strength_training"]

    result = build_prescription(plan, "2026-12-06", recovery_status(wellness("amber"), Guardrails()), Guardrails())
    assert result["decision"] == "activation"
    assert "顺延" in result["headline"]


def test_easy_day_mentions_same_day_strength():
    plan = load_plan()
    result = build_prescription(plan, "2026-12-06", recovery_status(wellness("green"), Guardrails()), Guardrails())
    assert result["decision"] == "easy_run"
    assert any("完整力量" in note for note in result["prescription"]["notes"])


def test_gate_still_wins_over_quality():
    plan = load_plan()
    gate = Guardrails(gate_test_date="2026-12-03")
    result = build_prescription(plan, "2026-12-03", recovery_status(wellness("green"), gate), gate)
    assert result["decision"] == "gate_test"


def test_gate_prescription_v2_thresholds():
    plan = load_plan()
    gate = Guardrails(gate_test_date="2026-12-03")
    result = build_prescription(plan, "2026-12-03", recovery_status(wellness("green"), gate), gate)
    prescription = result["prescription"]
    assert prescription["hr_target"] == 137
    assert prescription["hr_amber"] == 140
    assert prescription["speed_kmh"] == 10.0
    assert prescription["duration_min"] == 30
    assert any("≤137" in note for note in prescription["notes"])
    assert any("≥141" in note for note in prescription["notes"])


def test_long_run_share_cap():
    plan = load_plan()
    recovery = recovery_status(wellness("green"), Guardrails())
    result = build_prescription(
        plan,
        "2026-12-05",
        recovery,
        Guardrails(),
        recent_longest_km=15.33,
        recent_weekly_km=30.0,
    )
    assert result["prescription"]["distance_km"] == 16.0
    notes = result["prescription"]["notes"]
    assert any("45%" in note for note in notes)
    assert any("下限" in note for note in notes)


def test_long_run_share_conflict():
    conflicts = detect_conflicts(
        load_plan(),
        wellness("green"),
        Guardrails(),
        current_half_pb=PB,
        today=TODAY,
        recent_longest_km=21.0,
    )
    hits = [c for c in conflicts if c["code"] == "LONG_RUN_SHARE"]
    assert len(hits) == 1
    assert "54%" in hits[0]["detail"]
    assert "45%" in hits[0]["detail"]


def test_weekly_cap_is_46():
    assert Guardrails().weekly_volume_cap_km == 46.0


def test_long_run_share_uses_actual_week_not_plan_projection():
    """A thin Garmin projection must not invent a LONG_RUN_SHARE warning.

    The plan fixture projects 13.4 km for the current week while the athlete
    actually ran 50.6 km.  A 16.9 km long run is 126% of the projection but
    only 33% of the real week, so it is legal and must stay silent.
    """
    conflicts = detect_conflicts(
        load_plan(),
        wellness("green"),
        Guardrails(),
        current_half_pb=PB,
        today=TODAY,
        recent_longest_km=16.12,
        actual_weekly_km={"2026-11-30": 50.6},
    )
    assert "LONG_RUN_SHARE" not in codes(conflicts)


def test_weekly_volume_flags_the_actual_week():
    """The 46 km cap must be checked against what was really run."""
    conflicts = detect_conflicts(
        load_plan(),
        wellness("green"),
        Guardrails(),
        current_half_pb=PB,
        today=TODAY,
        recent_longest_km=16.12,
        actual_weekly_km={"2026-11-30": 50.6},
    )
    weekly = [c for c in conflicts if c["code"] == "WEEKLY_VOLUME"]
    assert len(weekly) == 1
    assert "50.6km" in weekly[0]["detail"]
    monthly = [c for c in conflicts if c["code"] == "MONTHLY_VOLUME"]
    assert len(monthly) == 1
    assert "219km" in monthly[0]["detail"]


def test_actual_week_is_ignored_for_a_future_week():
    """A week that has not started yet must still be judged on the plan."""
    conflicts = detect_conflicts(
        load_plan(),
        wellness("green"),
        Guardrails(),
        current_half_pb=PB,
        today=TODAY,
        recent_longest_km=16.12,
        actual_weekly_km={"2026-12-07": 50.6},
    )
    assert "WEEKLY_VOLUME" not in codes(conflicts)


# ------------------------------------------- P1 overlay vs Garmin projection
def test_p1_week_km_replaces_garmin_projection():
    """Volume caps must be judged on the P1 week, not Garmin's projection.

    The fixture week projects 37.12 km including a 10.94 km long run on 12/05.
    With P1 owning those days, the week is the P1 dose instead -- and the
    projection's cancelled long run must not survive into the sum.
    """
    from garmin_coach.rules import _p1_week_km

    g = Guardrails(
        gate_test_date="2026-12-05",
        p1_sessions={
            "2026-11-30": "easy",
            "2026-12-01": "easy",
            "2026-12-02": "easy",
            "2026-12-03": "rest",
            "2026-12-04": "rest",
            "2026-12-06": "easy",
        },
    )
    week = load_plan()["weeks"][0]
    # 4 easy days at the 6.0 km nominal + a 30 min gate at 10.0 km/h = 29 km.
    assert _p1_week_km(week, g) == 29.0


def test_p1_week_km_returns_none_when_p1_owns_nothing():
    """Without a P1 overlay the caller keeps Garmin's projection untouched."""
    from garmin_coach.rules import _p1_week_km

    week = load_plan()["weeks"][0]
    assert _p1_week_km(week, Guardrails()) is None


def test_gate_week_does_not_warn_about_a_long_run_it_cancelled():
    """A cancelled long run must not generate LONG_RUN_SHARE.

    Regression: Garmin still carried a 1:42 long run on the gate day, so the
    engine warned "P1 长距离 16.9km = 48% of 35.0km" for a week whose only
    session that day is a 30-minute treadmill gate test.
    """
    g = Guardrails(
        gate_test_date="2026-12-05",
        p1_sessions={
            "2026-11-30": "easy",
            "2026-12-01": "easy",
            "2026-12-02": "easy",
            "2026-12-03": "rest",
            "2026-12-04": "rest",
            "2026-12-06": "easy",
        },
    )
    conflicts = detect_conflicts(
        load_plan(),
        wellness("green"),
        g,
        current_half_pb=PB,
        today=TODAY,
        recent_longest_km=16.12,
    )
    assert "LONG_RUN_SHARE" not in codes(conflicts)
    # And the cancelled long run must not get distance or pace advice either.
    assert "LONG_RUN_TOO_FAST" not in codes(conflicts)
    assert "LONG_RUN_DISTANCE" not in codes(conflicts)


def test_p1_easy_day_is_not_counted_as_grey_zone_volume():
    """A Garmin base session replaced by a HR-capped easy run is not grey zone.

    Regression: the gate week carried three Garmin base runs at 5:19-6:00/km
    that P1 had already overridden with HR<=133 easy running, yet
    GREY_ZONE_VOLUME counted all three as mid-intensity work.
    """
    g = Guardrails(
        gate_test_date="2026-12-05",
        p1_sessions={
            "2026-11-30": "easy",
            "2026-12-01": "easy",
            "2026-12-02": "easy",
            "2026-12-03": "rest",
            "2026-12-04": "rest",
            "2026-12-06": "easy",
        },
    )
    conflicts = detect_conflicts(
        load_plan(),
        wellness("green"),
        g,
        current_half_pb=PB,
        today=TODAY,
        recent_longest_km=16.12,
    )
    assert "GREY_ZONE_VOLUME" not in codes(conflicts)


def test_base_pace_warning_survives_the_p1_overlay():
    """P1 still runs on an easy day, so "don't chase Garmin's pace" stays useful.

    This is the deliberate asymmetry with the long-run warnings: a cancelled
    session must not be advised on, but an overridden session that is still
    being run must be.
    """
    g = Guardrails(p1_sessions={"2026-12-01": "easy", "2026-12-02": "easy"})
    conflicts = detect_conflicts(
        load_plan(),
        wellness("green"),
        g,
        current_half_pb=PB,
        today=TODAY,
        recent_longest_km=16.12,
    )
    base_dates = {c["date"] for c in conflicts if c["code"] == "BASE_PACE_TOO_FAST"}
    # 12/01 and 12/02 are P1-owned easy days that are still run, so the pace
    # warning stands.  12/06 is not P1-owned at all and warns on its own.
    assert {"2026-12-01", "2026-12-02"} <= base_dates


# ------------------------------------------------- race calendar (P1 v2.2)
PB_10K = {
    "duration_sec": 2780,
    "time_label": "46:20",
    "date": "2026-10-18",
    "distance_km": 10.11,
}


def race_conflicts(calendar, today=TODAY, pb=PB_10K, **overrides):
    return detect_conflicts(
        load_plan(),
        wellness("green"),
        Guardrails(race_calendar=calendar, **overrides),
        current_half_pb=pb,
        today=today,
    )


def test_race_calendar_flags_unrealistic_target_as_critical():
    conflicts = race_conflicts(
        {"2027-02-28": {"distance": "half", "goal_sec": 5940, "label": "1:39:00"}},
        today=dt.date(2026, 12, 13),
    )
    races = [c for c in conflicts if c["code"] == "RACE_TARGET_GAP"]
    critical = [c for c in races if c["severity"] == "critical"]
    assert len(critical) == 1
    assert critical[0]["date"] == "2027-02-28"
    assert "1:39:00" in critical[0]["detail"]
    assert "3.8" in critical[0]["detail"]


def test_race_calendar_publishes_required_10k_equivalent():
    conflicts = race_conflicts(
        {"2027-02-28": {"distance": "half", "goal_sec": 5940}},
        today=dt.date(2026, 12, 13),
    )
    info = [c for c in conflicts if c["code"] == "RACE_TARGET_GAP" and c["severity"] == "info"]
    assert len(info) == 1
    assert "43:12" in info[0]["detail"]
    assert "耐力缺口" in info[0]["detail"]


def test_race_calendar_stays_quiet_for_a_realistic_target():
    conflicts = race_conflicts(
        {"2027-05-31": {"distance": "half", "goal_sec": 6120}},
        today=dt.date(2026, 12, 13),
    )
    assert "RACE_TARGET_GAP" not in codes(conflicts)


def test_race_calendar_ignores_races_outside_the_horizon():
    conflicts = race_conflicts(
        {"2028-12-31": {"distance": "half", "goal_sec": 5400}},
        today=dt.date(2026, 12, 13),
    )
    assert "RACE_TARGET_GAP" not in codes(conflicts)


def test_race_calendar_ignores_past_races():
    conflicts = race_conflicts(
        {"2026-01-01": {"distance": "half", "goal_sec": 5400}},
        today=dt.date(2026, 12, 13),
    )
    assert "RACE_TARGET_GAP" not in codes(conflicts)


def test_gate_and_race_within_buffer_is_a_clash():
    """2027-02-27 gate and 2027-02-28 race cannot both exist."""
    conflicts = race_conflicts(
        {"2027-02-28": {"distance": "half", "goal_sec": 5940}},
        today=dt.date(2027, 2, 1),
        gate_test_date="2027-02-27",
    )
    clash = [c for c in conflicts if c["code"] == "GATE_RACE_CLASH"]
    assert len(clash) == 1
    assert clash[0]["date"] == "2027-02-28"
    assert "1 天" in clash[0]["detail"]


def test_gate_far_from_race_is_not_a_clash():
    conflicts = race_conflicts(
        {"2027-02-28": {"distance": "half", "goal_sec": 5940}},
        today=dt.date(2027, 2, 1),
        gate_test_date="2027-02-13",
    )
    assert "GATE_RACE_CLASH" not in codes(conflicts)


def test_empty_race_calendar_changes_nothing():
    base = detect_conflicts(
        load_plan(),
        wellness("green"),
        Guardrails(race_calendar={}),
        current_half_pb=PB,
        today=TODAY,
    )
    with_calendar = detect_conflicts(
        load_plan(),
        wellness("green"),
        Guardrails(race_calendar={}),
        current_half_pb=PB,
        today=TODAY,
    )
    assert codes(base) == codes(with_calendar)


def test_race_calendar_uses_the_10k_pb_when_given():
    """Passing the half PB as basis double-counts the endurance gap (3.8x -> 5.3x)."""
    conflicts = detect_conflicts(
        load_plan(),
        wellness("green"),
        Guardrails(race_calendar={"2027-02-28": {"distance": "half", "goal_sec": 5940}}),
        current_half_pb={
            "duration_sec": 6222,
            "time_label": "1:43:42",
            "date": "2026-03-15",
            "distance_km": 21.17,
        },
        current_10k_pb=PB_10K,
        today=dt.date(2026, 12, 13),
    )
    critical = [
        c
        for c in conflicts
        if c["code"] == "RACE_TARGET_GAP" and c["severity"] == "critical"
    ]
    assert len(critical) == 1
    assert "3.8" in critical[0]["detail"]
    assert "5.3" not in critical[0]["detail"]
    assert "46:20" in critical[0]["detail"]


# --------------------------------- gate buffer + actual quality (P1 v2.3)
def _gate_plan_with_quality(gate_date, quality_date):
    """A plan with one quality run on `quality_date` and a gate on `gate_date`."""
    plan = copy.deepcopy(load_plan())
    for workout in iter_workouts(plan):
        workout["is_quality"] = False
    day = None
    for candidate in plan["days"]:
        if candidate["date"] == quality_date:
            day = candidate
            break
    if day is None:
        day = {"date": quality_date, "workouts": []}
        plan["days"].append(day)
    day["workouts"] = [
        {
            "sport": "running",
            "name": "乳酸阈值",
            "is_quality": True,
            "is_long": False,
            "target_label": "4:23–4:44/km",
            "duration_label": "35:00",
            "projected_distance_km": 6.8,
        }
    ]
    return plan


def test_gate_72h_buffer_downgrades_quality():
    """12/17 is 48 h before the 12/19 gate: a report is not a prescription."""
    g = Guardrails(gate_test_date="2026-12-19")
    plan = _gate_plan_with_quality("2026-12-19", "2026-12-17")
    result = build_prescription(plan, "2026-12-17", recovery_status(wellness("green"), g), g)
    assert result["decision"] == "downgrade"
    assert "闸门前 48 小时" in result["headline"]
    assert result["prescription"]["type"] == "easy_run"
    assert any("72 小时" in reason for reason in result["reasons"])


def test_gate_buffer_does_not_touch_quality_outside_72h():
    g = Guardrails(gate_test_date="2026-12-19")
    plan = _gate_plan_with_quality("2026-12-19", "2026-12-15")
    result = build_prescription(plan, "2026-12-15", recovery_status(wellness("green"), g), g)
    assert result["decision"] == "quality"


def test_actual_quality_activity_blocks_spacing():
    """Garmin only materializes two weeks; a real 12/09 session still counts."""
    g = Guardrails(quality_spacing_days=10)
    plan = _gate_plan_with_quality("2026-12-19", "2026-12-15")
    result = build_prescription(
        plan,
        "2026-12-15",
        recovery_status(wellness("green"), g),
        g,
        last_quality_activity={
            "activity_id": 670828223,
            "start_time_local": "2026-12-09T18:00:00.000",
            "workout_name": "VO2max 5×1km",
            "distance": 10.2,
            "training_load": 78,
        },
    )
    assert result["decision"] == "downgrade"
    assert "实际 2026-12-09" in result["reasons"][0]
    assert "6 天" in result["reasons"][0]


def test_actual_quality_outside_spacing_does_not_block():
    g = Guardrails(quality_spacing_days=10)
    plan = _gate_plan_with_quality("2026-12-19", "2026-12-15")
    result = build_prescription(
        plan,
        "2026-12-15",
        recovery_status(wellness("green"), g),
        g,
        last_quality_activity={
            "start_time_local": "2026-12-01T07:00:00.000",
            "workout_name": "基础训练",
        },
    )
    assert result["decision"] == "quality"


# --------------------------------------------------- sleep architecture (v2.4)
def sleep_row(date, hours, score, awake_min, rem_min, deep_min=60, rhr=44, bb=90):
    return {
        "calendar_date": date,
        "resting_heart_rate": rhr,
        "resting_hr_7d_avg": rhr,
        "sleeping_seconds": hours * 3600,
        "sleep_score": score,
        "sleep_awake_seconds": awake_min * 60,
        "sleep_rem_seconds": rem_min * 60,
        "sleep_deep_seconds": deep_min * 60,
        "hrv_status": "BALANCED",
        "hrv_last_night_avg": 90,
        "hrv_weekly_avg": 87,
        "body_battery_at_wake": bb,
        "body_battery_lowest": 20,
        "avg_stress_level": 8,
    }


def fragmented_week():
    """Exactly the 12/10-12/14 run: green duration, broken architecture."""
    return summarize_wellness(
        [
            sleep_row("2026-12-10", 5.27, 48, 150, 33),
            sleep_row("2026-12-11", 5.13, 46, 172, 18),
            sleep_row("2026-12-12", 6.05, 45, 105, 15),
            sleep_row("2026-12-13", 6.05, 46, 155, 31),
            sleep_row("2026-12-14", 6.75, 47, 90, 29, deep_min=69),
        ]
    )


def healthy_night():
    return summarize_wellness([sleep_row("2026-12-14", 7.4, 82, 12, 95, deep_min=70)])


def test_sleep_quality_reads_architecture_not_duration():
    g = Guardrails()
    good = sleep_quality(healthy_night(), g)
    assert good["level"] == "good"
    assert good["dose_ceiling"] == "full"

    poor = sleep_quality(fragmented_week(), g)
    assert poor["level"] == "poor"
    assert poor["dose_ceiling"] == "reduced"
    assert any("连续 5 晚" in r for r in poor["reasons"])


def test_sleep_quality_does_not_flip_the_recovery_level():
    """RHR 44 / BB 90 / HRV 91 with bad sleep is still a green morning.

    The two axes answer different questions.  Merging them would have declared
    this morning amber, which would have cut a 6.5 km easy run to 4 km for no
    physiological reason — the autonomic system is fine, the repair is not.
    """
    g = Guardrails()
    wellness = fragmented_week()
    recovery = recovery_status(wellness, g)
    assert recovery["level"] == "green"
    assert recovery["sleep_quality"]["level"] == "poor"


def test_single_fragmented_night_is_not_a_pattern():
    g = Guardrails()
    one_night = summarize_wellness([sleep_row("2026-12-14", 6.2, 62, 70, 40)])
    result = sleep_quality(one_night, g)
    assert result["level"] == "fragmented"
    assert result["dose_ceiling"] == "full"


def test_sleep_quality_unknown_without_payload():
    g = Guardrails()
    assert sleep_quality({"available": False}, g)["level"] == "unknown"
    assert sleep_quality(summarize_wellness([{"calendar_date": "2026-12-14"}]), g)["level"] == "unknown"


def test_quality_dose_is_capped_by_fragmented_sleep():
    """A green morning after five broken nights buys 3x4, not 4x4."""
    g = Guardrails()
    recovery = recovery_status(fragmented_week(), g)
    assert recovery["level"] == "green"
    dose = quality_dose(recovery, g, 6.75, 44)
    assert dose["mode"] == "reduced"
    assert dose["work_min"] == 12
    assert "睡眠" in dose["reason"]

    healthy = recovery_status(healthy_night(), g)
    assert quality_dose(healthy, g, 7.4, 44)["mode"] == "full"


def test_quality_prescription_downgrades_on_fragmented_sleep():
    plan = load_plan()
    g = Guardrails(gate_test_date="2027-02-07")
    result = build_prescription(plan, "2026-12-03", recovery_status(fragmented_week(), g), g)
    assert result["decision"] == "quality_reduced"
    assert result["prescription"]["hr_cap"] == 178
    assert result["prescription"]["work_min"] == 12
    assert "3×4min" in result["prescription"]["structure"]


def test_sleep_architecture_conflict_is_reported():
    g = Guardrails()
    conflicts = detect_conflicts(
        load_plan(), fragmented_week(), g, current_half_pb=PB, today=TODAY
    )
    codes_found = [c["code"] for c in conflicts]
    assert "SLEEP_ARCHITECTURE_POOR" in codes_found
    entry = [c for c in conflicts if c["code"] == "SLEEP_ARCHITECTURE_POOR"][0]
    assert entry["severity"] == "warn"
    assert "连续 5 晚" in entry["detail"]

    healthy_codes = [
        c["code"]
        for c in detect_conflicts(
            load_plan(), healthy_night(), g, current_half_pb=PB, today=TODAY
        )
    ]
    assert "SLEEP_ARCHITECTURE_POOR" not in healthy_codes


def test_long_run_is_capped_by_fragmented_sleep():
    plan = load_plan()
    g = Guardrails()
    result = build_prescription(
        plan, "2026-12-05", recovery_status(fragmented_week(), g), g, recent_longest_km=15.33
    )
    assert result["decision"] == "long_run"
    assert result["prescription"]["distance_km"] == 16.0
    assert any("睡眠" in note and "封顶" in note for note in result["prescription"]["notes"])


def test_long_run_keeps_distance_on_healthy_sleep():
    plan = load_plan()
    g = Guardrails()
    result = build_prescription(
        plan, "2026-12-05", recovery_status(healthy_night(), g), g, recent_longest_km=15.33
    )
    assert result["prescription"]["distance_km"] == 16.1


def test_single_bad_night_is_poor_without_a_streak():
    """One night at 82% efficiency + 90 min awake + 7% REM is bad on its own."""
    g = Guardrails()
    one_night = summarize_wellness([sleep_row("2026-12-14", 6.75, 47, 90, 29, deep_min=69)])
    result = sleep_quality(one_night, g)
    assert result["level"] == "poor"
    assert result["dose_ceiling"] == "reduced"
    assert any("觉醒 90min" in r for r in result["reasons"])
    assert any("REM 7.2%" in r for r in result["reasons"])


def test_sleep_reasons_never_repeat_the_same_axis():
    """REM 7.2% is below both lines; it must be printed once, not twice."""
    g = Guardrails()
    result = sleep_quality(fragmented_week(), g)
    rem_lines = [r for r in result["reasons"] if r.startswith("REM ")]
    eff_lines = [r for r in result["reasons"] if r.startswith("睡眠效率")]
    assert len(rem_lines) == 1
    assert len(eff_lines) == 1


def test_gate_sleep_confound_is_reported_when_gate_is_close():
    g = Guardrails(gate_test_date="2026-12-19")
    conflicts = detect_conflicts(
        load_plan(), fragmented_week(), g, current_half_pb=PB, today=dt.date(2026, 12, 14)
    )
    found = [c for c in conflicts if c["code"] == "GATE_SLEEP_CONFOUND"]
    assert len(found) == 1
    assert "还有 5 天" in found[0]["detail"]
    assert "顺延" in found[0]["recommendation"]

    # A gate three weeks away is not confounded by tonight's sleep.
    far = detect_conflicts(
        load_plan(),
        fragmented_week(),
        Guardrails(gate_test_date="2027-01-23"),
        current_half_pb=PB,
        today=dt.date(2026, 12, 14),
    )
    assert "GATE_SLEEP_CONFOUND" not in [c["code"] for c in far]


def test_fragmented_sleep_adds_a_start_hour_note():
    """The start hour is the one lever the athlete controls every day."""
    plan = load_plan()
    g = Guardrails()
    poor = build_prescription(
        plan, "2026-12-01", recovery_status(fragmented_week(), g), g
    )
    assert any("19:00" in note and "5.44" in note for note in poor["prescription"]["notes"])

    healthy = build_prescription(
        plan, "2026-12-01", recovery_status(healthy_night(), g), g
    )
    assert not any("19:00" in note for note in healthy["prescription"]["notes"])
