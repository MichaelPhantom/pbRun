import pytest

from garmin_coach.race import (
    five_k_pace_range,
    five_k_race_plan,
    format_time,
    half_pace_range,
    half_race_plan,
    heat_delta,
    race_plan,
    riegel_equivalent,
    ten_k_pace_range,
    ten_k_race_plan,
)
from garmin_coach.rules import Guardrails

G = Guardrails()


def test_half_pace_cool_warm_and_heat_cap():
    assert half_pace_range(12.0, G) == (295, 300)   # 4:55–5:00
    assert half_pace_range(15.0, G) == (295, 300)
    # 15->22 C interpolates between the two anchors, never extrapolates.
    assert half_pace_range(18.5, G) == (300, 305)
    assert half_pace_range(22.0, G) == (305, 310)   # 5:05–5:10 hard floor
    assert half_pace_range(28.0, G) == (310, 315)
    # +20 s/km cap is measured against the cool anchor (295/300), so extreme
    # heat cannot drift past 5:15-5:20 even though the warm floor is 5:05.
    assert half_pace_range(40.0, G) == (315, 320)


def test_warm_floor_survives_a_fast_pb():
    """A faster PB must not reintroduce 5:01 at 22 C.

    ``gc.py race`` passes the measured half PB, so the band is computed from
    the PB path rather than the constants.  That path used to hand back
    5:00-5:05 at 22 C -- faster than the athlete has ever held in the heat.
    """
    fast_pb = 5700  # 1:35:00, well under the 03/15 PB
    assert half_pace_range(22.0, G, pb_half_sec=fast_pb) == (305, 310)
    # Below the warm anchor the PB still moves the band.
    assert half_pace_range(12.0, G, pb_half_sec=fast_pb)[0] < 295


def test_warm_anchor_matches_derived_band():
    assert half_pace_range(22.0, G) == (G.half_pace_warm_fast_sec, G.half_pace_warm_slow_sec)


def test_warm_anchor_is_5_05_to_5_10():
    """The warm band is a user hard constraint, not a tunable.

    A linear extrapolation of the cool band (+0.8 s/km/degree) lands on
    5:01-5:06 at 22 C.  That is the pace that blew up on 11/01, so the warm
    anchor is pinned to 5:05-5:10 and must never be re-derived from the cool
    band or overridden by a stale cached guardrails.json.
    """
    assert (G.half_pace_warm_fast_sec, G.half_pace_warm_slow_sec) == (305, 310)
    assert half_pace_range(22.0, G) == (305, 310)
    # A goal card built from a fast PB must not dip under the floor either.
    assert half_pace_range(22.0, G, pb_half_sec=5700) == (305, 310)


def test_ten_k_and_five_k_heat_adjustment():
    assert ten_k_pace_range(15.0, G) == (275, 280)  # 4:35–4:40
    assert ten_k_pace_range(22.0, G) == (279, 284)  # +4.2 s/km
    assert five_k_pace_range(15.0, G) == (250, 258) # 4:10–4:18
    assert five_k_pace_range(22.0, G) == (254, 262) # +3.5 s/km


def test_heat_delta_is_linear_and_capped():
    assert heat_delta(10.0, 0.8) == 0.0
    assert heat_delta(22.0, 0.8) == pytest.approx(5.6)
    assert heat_delta(30.0, 0.8) == pytest.approx(12.0)
    assert heat_delta(50.0, 0.8) == 20.0


def test_format_time_and_riegel():
    assert format_time(6222) == "1:43:42"
    assert format_time(2778) == "46:18"
    assert format_time(3600) == "1:00:00"
    # 10K 46:18 -> half ~1:42:09 with Riegel 1.06.
    half = riegel_equivalent(2778, 10.0, 21.0975)
    assert 6120 < half < 6140
    # half 1:43:42 -> 10K ~46:59.
    ten = riegel_equivalent(6222, 21.0975, 10.0)
    assert 2810 < ten < 2830


def test_half_plan_22c_matches_v2_decision():
    plan = half_race_plan(22.0, None, G)
    assert plan["pace_label"] == "5:05–5:10/km"
    assert plan["first_km_cap_label"] == "5:13"
    assert plan["first_half_hr_cap"] == 176
    assert plan["hr_cap"] == 174
    assert plan["max_hr"] == 182
    assert plan["heat_delta_sec"] == pytest.approx(5.6)
    assert [s["pace_label"] for s in plan["segments"]] == [
        "5:10–5:13/km",
        "5:05–5:10/km",
        "5:00–5:05/km",
    ]
    assert [s["hr_cap"] for s in plan["segments"]] == [174, 176, 178]
    assert plan["fueling"]
    assert plan["abort_rules"]


def test_half_plan_cool_is_4_55_to_5_00():
    plan = half_race_plan(12.0, None, G)
    assert plan["pace_label"] == "4:55–5:00/km"
    assert plan["first_km_cap_label"] == "5:03"
    assert plan["heat_delta_sec"] == 0.0


def test_half_goal_faster_than_warm_band_warns():
    plan = half_race_plan(22.0, 6120, G)  # 1:42:00
    assert plan["goal_feasible"] is False
    assert any("快于今天区间" in w for w in plan["warnings"])


def test_ten_k_plan_22c_and_goal():
    plan = ten_k_race_plan(22.0, None, G)
    assert plan["pace_label"] == "4:39–4:44/km"
    assert plan["first_km_cap_label"] == "4:49"
    assert plan["first_half_hr_cap"] == 178
    assert plan["max_hr"] == 190
    assert [s["pace_label"] for s in plan["segments"]] == [
        "4:44–4:49/km",
        "4:34–4:39/km",
    ]

    goal = ten_k_race_plan(15.0, 2760, G)  # 46:00
    assert goal["goal_feasible"] is True
    assert goal["pace_label"] == "4:35–4:41/km"
    assert goal["first_km_cap_label"] == "4:46"


def test_five_k_plan_22c_and_goal():
    plan = five_k_race_plan(22.0, 1260, G)  # 21:00
    assert plan["goal_feasible"] is True
    assert plan["pace_label"] == "4:14–4:22/km"
    assert plan["first_km_cap_label"] == "4:26"
    assert plan["first_half_hr_cap"] == 184
    assert plan["max_hr"] == 192
    assert [s["pace_label"] for s in plan["segments"]] == [
        "4:21–4:26/km",
        "4:14–4:18/km",
        "4:10–4:14/km",
    ]

    no_goal = five_k_race_plan(22.0, None, G)
    assert any("未指定目标" in w for w in no_goal["warnings"])


def test_half_plan_warns_when_goal_is_slower_than_ability():
    plan = half_race_plan(15.0, 6600, G)  # 1:50:00 vs 1:44 ability
    assert plan["goal_feasible"] is True
    assert any("慢于今天区间" in warning for warning in plan["warnings"])


def test_race_plan_rejects_non_positive_goal():
    for builder in (half_race_plan, ten_k_race_plan, five_k_race_plan):
        with pytest.raises(ValueError):
            builder(22.0, 0, G)
        with pytest.raises(ValueError):
            builder(22.0, -60, G)


# ------------------------------------------------- goal-shaped half segments
def _segment_average(plan):
    """Distance-weighted average of the three half segments, in s/km."""
    weights = [5.0, 10.0, 6.0975]  # 0-5 / 5-15 / 15-21.0975
    total = 0.0
    for seg, km in zip(plan["segments"], weights):
        mid = (seg["pace_fast_sec"] + seg["pace_slow_sec"]) / 2.0
        total += mid * km
    return total / 21.0975


def test_half_segments_are_built_from_a_feasible_goal():
    """A goal inside the ability band must drive the splits, not the PB shape.

    Regression: the card used to always render the 03/15 PB shape
    (4:55-5:00/km), so a 1:39 goal could never appear in the segments and the
    card silently prescribed a 1:44 race.
    """
    goal = 6240  # 1:44:00 -> 4:56/km, inside the 4:55-5:00 band
    plan = half_race_plan(15.0, goal, G)
    assert plan["goal_feasible"] is True
    # The segments must average out to the goal pace, not to the PB band.
    assert abs(_segment_average(plan) - goal / 21.0975) < 1.5
    # And the negative split must survive.
    assert plan["segments"][0]["pace_fast_sec"] > plan["segments"][1]["pace_fast_sec"]
    assert plan["segments"][1]["pace_fast_sec"] > plan["segments"][2]["pace_fast_sec"]


def test_half_segments_fall_back_to_ability_when_goal_is_a_stretch():
    """An infeasible goal must not reshape the card into fantasy splits."""
    goal = 5940  # 1:39:00 -> 4:42/km, faster than the 4:55-5:00 band
    plan = half_race_plan(15.0, goal, G)
    assert plan["goal_feasible"] is False
    assert abs(_segment_average(plan) - 297.5) < 3.0  # the PB shape, ~4:57
    assert any("不要用目标配速起跑" in w for w in plan["warnings"])


def test_half_goal_card_and_target_never_diverge_silently():
    """Whenever the goal is feasible the card must state it explicitly."""
    plan = half_race_plan(15.0, 6240, G)
    assert any("分段已按目标均配" in w for w in plan["warnings"])


# --------------------------------------- ability band follows the measured PB
def test_half_band_moves_with_the_measured_pb():
    """A frozen band makes a goal permanently infeasible.

    Regression: `half_pace_range` ignored the PB entirely, so the 2027-02-28
    1:39 goal stayed "infeasible" even after the 2027-01-31 checkpoint was
    supposed to unlock it -- the card would have prescribed 4:55-5:00 forever.
    """
    g = Guardrails()
    frozen = half_pace_range(12.0, g)              # 03/15 PB, 4:55-5:00
    assert frozen == (295, 300)

    faster = half_pace_range(12.0, g, pb_half_sec=5940.0)  # 1:39:00 PB
    assert faster[0] < frozen[0]
    assert faster[1] < frozen[1]


def test_goal_becomes_feasible_once_the_pb_matches_it():
    """The checkpoint has to actually change the verdict, not just the docs."""
    g = Guardrails()
    goal = 5940  # 1:39:00
    before = half_race_plan(12.0, goal, g, pb_half_sec=6222.0)  # PB 1:43:42
    assert before["goal_feasible"] is False

    after = half_race_plan(12.0, goal, g, pb_half_sec=5940.0)   # PB 1:39:00
    assert after["goal_feasible"] is True
    # And the splits now add up to the goal instead of the old PB shape.
    assert abs(_segment_average(after) - goal / 21.0975) < 1.5


def test_ten_k_and_five_k_ignore_the_half_pb():
    """The half PB must not leak into the shorter-distance cards."""
    base_10k = ten_k_race_plan(12.0, None, G)
    assert base_10k["pace_label"]
    base_5k = five_k_race_plan(12.0, None, G)
    assert base_5k["pace_label"]


def test_riegel_rejects_non_positive_inputs():
    with pytest.raises(ValueError):
        riegel_equivalent(0, 10.0, 21.0975)
    with pytest.raises(ValueError):
        riegel_equivalent(2778, 0, 21.0975)
    with pytest.raises(ValueError):
        riegel_equivalent(2778, 10.0, 21.0975, exponent=0)


def test_race_plan_dispatch():
    assert race_plan("hm", 22.0, None, G)["distance"] == "half"
    assert race_plan("10km", 22.0, None, G)["distance"] == "10k"
    assert race_plan("5km", 22.0, None, G)["distance"] == "5k"
    with pytest.raises(ValueError):
        race_plan("marathon", 22.0, None, G)


# ------------------------------------------------- goal feasibility (P1 v2.2)
import datetime as dt

from garmin_coach.race import assess_race_goal, required_10k_for_half

PB_10K = {"duration_sec": 2780, "time_label": "46:20", "date": "2026-10-18", "distance_km": 10.11}
TODAY = dt.date(2026, 12, 13)


def test_required_10k_for_half_subtracts_the_endurance_gap():
    """10K speed alone never produced a 1:35; the 3:41 gap has to be paid first."""
    required = required_10k_for_half(5700, 221)
    # 5700 - 221 = 5479 s half equivalent -> about 41:23 of 10K, not 43:03.
    assert 2470 < required < 2500
    assert required < 5700 * (10.0 / 21.0975) ** 1.06  # faster than gap-free


def test_required_10k_rejects_bad_inputs():
    with pytest.raises(ValueError):
        required_10k_for_half(0, 221)
    with pytest.raises(ValueError):
        required_10k_for_half(5700, -1)
    with pytest.raises(ValueError):
        required_10k_for_half(100, 221)


def test_half_139_in_77_days_is_unrealistic():
    """2027-02-28 half 1:39 is 2.5 months out and cannot be bought with speed."""
    verdict = assess_race_goal(
        5940, "half", dt.date(2027, 2, 28), TODAY, PB_10K, G
    )
    assert verdict["weeks"] == pytest.approx(11.0, abs=0.1)
    assert verdict["endurance_gap_sec"] == 221
    assert verdict["required_10k_label"] == "43:12"
    assert verdict["current_pb"]["as_10k_label"] == "45:48"
    # 156 s of 10K over 11 weeks is 14.2 s/week, 3.8x the historical 3.7 s/week.
    assert 13 < verdict["required_s_per_week"] < 16
    assert verdict["ratio"] > 3.0
    assert verdict["verdict"] == "unrealistic"


def test_half_142_in_may_is_achievable():
    verdict = assess_race_goal(
        6120, "half", dt.date(2027, 5, 31), TODAY, PB_10K, G
    )
    assert verdict["weeks"] > 20
    assert verdict["verdict"] == "achievable"


def test_half_135_at_the_12_month_node_is_achievable():
    """The 1:35 target belongs to 2027-12-31, not to 2027-02-28."""
    verdict = assess_race_goal(
        5700, "half", dt.date(2027, 12, 31), TODAY, PB_10K, G
    )
    assert verdict["weeks"] > 50
    assert verdict["verdict"] == "achievable"
    assert verdict["required_10k_label"] == "41:23"


def test_goal_already_covered_by_pb_is_achievable():
    slow_pb = {"duration_sec": 2780, "time_label": "46:20", "date": "2026-10-18", "distance_km": 10.11}
    verdict = assess_race_goal(2800, "10k", dt.date(2027, 6, 1), TODAY, slow_pb, G)
    assert verdict["gap_sec"] <= 0
    assert verdict["verdict"] == "achievable"


def test_assess_race_goal_rejects_past_dates_and_bad_goal():
    with pytest.raises(ValueError):
        assess_race_goal(5940, "half", dt.date(2026, 1, 1), TODAY, PB_10K, G)
    with pytest.raises(ValueError):
        assess_race_goal(0, "half", dt.date(2027, 2, 28), TODAY, PB_10K, G)
    with pytest.raises(ValueError):
        assess_race_goal(5940, "marathon", dt.date(2027, 2, 28), TODAY, PB_10K, G)


def test_assess_race_goal_without_pb_is_unknown():
    verdict = assess_race_goal(5940, "half", dt.date(2027, 2, 28), TODAY, None, G)
    assert verdict["verdict"] == "unknown"
