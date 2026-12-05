import pytest

from garmin_coach.race import (
    five_k_race_plan,
    half_pace_range,
    half_race_plan,
    race_plan,
    ten_k_race_plan,
)
from garmin_coach.rules import Guardrails

G = Guardrails()


def test_half_pace_cool_and_warm():
    assert half_pace_range(12.0, G) == (295, 300)   # 4:55–5:00
    assert half_pace_range(15.0, G) == (295, 300)
    assert half_pace_range(22.0, G) == (305, 310)   # 5:05–5:10
    assert half_pace_range(28.0, G) == (305, 310)


def test_half_pace_interpolates_between_15_and_22():
    fast, slow = half_pace_range(18.5, G)
    assert 295 < fast < 305
    assert 300 < slow < 310
    assert fast < slow


def test_half_plan_first_km_and_negative_split():
    plan = half_race_plan(22.0, goal_sec=6222, guardrails=G)
    assert plan["pace_label"] == "5:05–5:10/km"
    assert plan["first_km_cap_sec"] >= G.half_first_km_cap_sec
    # The last segment must be faster than the middle segment (negative split).
    assert plan["segments"][-1]["pace_fast_sec"] < plan["segments"][1]["pace_fast_sec"]
    # 15 km before the 180+ ceiling.
    assert plan["segments"][1]["hr_cap"] == 175
    assert plan["segments"][2]["hr_cap"] == G.half_hr_cap
    assert plan["segments"][3]["hr_cap"] == 180
    assert plan["hr_cap"] == G.half_hr_cap
    assert plan["lthr"] == G.lthr


def test_half_plan_warns_when_goal_is_faster_than_warm_band():
    plan = half_race_plan(22.0, goal_sec=6180, guardrails=G)  # 1:43:00
    assert plan["goal_feasible"] is False
    assert plan["warnings"]
    assert "5:05–5:10" in plan["warnings"][0]


def test_half_plan_heat_note_uses_temperature():
    warm = half_race_plan(22.0, guardrails=G)
    cool = half_race_plan(12.0, guardrails=G)
    assert "5:05–5:10" in warm["heat_note"]
    assert "4:55–5:00" in cool["heat_note"]


def test_ten_k_plan_has_first_km_cap_and_ordered_paces():
    plan = ten_k_race_plan(25.0, goal_sec=2751, guardrails=G)  # 45:51
    assert plan["first_km_cap_sec"] == G.ten_k_first_km_cap_sec
    assert plan["segments"][0]["pace_slow_sec"] >= plan["segments"][0]["pace_fast_sec"]
    assert plan["segments"][-1]["hr_cap"] == 182
    assert plan["warnings"]


def test_five_k_plan_and_dispatch():
    plan = five_k_race_plan(22.0, goal_sec=1200, guardrails=G)
    assert plan["distance"] == "5k"
    assert plan["first_km_cap_sec"] > plan["goal_pace_sec"]
    assert race_plan("half", 22.0, None, G)["distance"] == "half"
    assert race_plan("10k", 22.0, None, G)["distance"] == "10k"
    with pytest.raises(ValueError):
        race_plan("marathon", 22.0, None, G)
