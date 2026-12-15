import datetime as dt
import json

from conftest import FIXTURES
from garmin_coach.db import summarize_wellness
from garmin_coach.model import find_day, find_week, normalize_plan
from garmin_coach.render import (
    render_brief,
    render_day,
    render_plan,
    render_week,
    render_week_vs_actual,
)
from garmin_coach.rules import Guardrails, build_prescription, detect_conflicts, recovery_status

TODAY = dt.date(2026, 12, 1)
PB = {"duration_sec": 6189, "time_label": "1:43:09", "date": "2026-11-01"}


def load_plan():
    raw = json.loads((FIXTURES / "plan_fbt.json").read_text(encoding="utf-8"))
    events = json.loads((FIXTURES / "events_plan.json").read_text(encoding="utf-8"))
    details = {}
    for name in ("workout_base.json", "workout_sprint.json", "workout_strength.json"):
        payload = json.loads((FIXTURES / name).read_text(encoding="utf-8"))
        details[payload["workoutUuid"]] = payload
    return normalize_plan(raw, events, details, fetched_at="2026-12-01T06:00:00")


def amber_wellness():
    return summarize_wellness(
        [
            {
                "calendar_date": "2026-11-30",
                "resting_heart_rate": 46,
                "resting_hr_7d_avg": 46,
                "sleeping_seconds": 6.3 * 3600,
                "sleep_score": 64,
                "sleep_deep_seconds": 28 * 60,
                "sleep_rem_seconds": 60 * 60,
                "sleep_avg_heart_rate": 53,
                "hrv_last_night_avg": 84,
                "hrv_weekly_avg": 84,
                "hrv_status": "BALANCED",
                "body_battery_at_wake": 76,
                "body_battery_lowest": 5,
                "avg_stress_level": 24,
                "total_steps": 5835,
                "active_kilocalories": 99,
            }
        ]
    )


def test_render_plan_overview():
    text = render_plan(load_plan(), today="2026-12-01")
    assert "# 半马129 计划 · Garmin Coach" in text
    assert "1:29:30" in text
    assert "4:15" in text
    assert "进展期" in text
    assert "第 5 周" in text
    assert "## 2026-12-01 周二" in text


def test_render_day_keeps_garmin_targets():
    text = render_day(load_plan(), "2026-12-01")
    assert "跑前激活1" in text
    assert "基础训练" in text
    assert "5:19–6:00/km" in text
    assert "49:00" in text
    assert "弓步抬膝" in text


def test_render_week_lists_all_days():
    text = render_week(load_plan(), "2026-12-01")
    for date_str in ("2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"):
        assert date_str in text
    assert "冲刺训练" in text
    assert "长距离跑" in text
    assert "跑步 5 次 / 37.1km" in text


def test_render_brief_sections():
    plan = load_plan()
    recovery = recovery_status(amber_wellness(), Guardrails())
    prescription = build_prescription(plan, "2026-12-01", recovery, Guardrails(), recent_longest_km=15.33)
    conflicts = detect_conflicts(plan, amber_wellness(), Guardrails(), current_half_pb=PB, today=TODAY)
    brief = {
        "date": "2026-12-01",
        "plan": plan,
        "week": find_week(plan, "2026-12-01"),
        "recovery": recovery,
        "wellness": amber_wellness(),
        "load": {
            "available": True,
            "sessions_7d": 6,
            "running_km_7d": 38.71,
            "load_7d": 374,
            "sessions_28d": 21,
            "running_km_28d": 145.32,
            "load_28d": 1453,
            "acwr": 1.03,
        },
        "activities": [],
        "conflicts": conflicts,
        "prescription": prescription,
    }
    text = render_brief(brief)
    assert "# Garmin Coach 日报 · 2026-12-01 周二" in text
    assert "## 今日结论" in text
    assert "恢复跑：HR≤128" in text
    assert "## Garmin 今天安排" in text
    assert "## 恢复状态：黄灯" in text
    assert "2026-11-30" in text
    assert "## 本周计划 vs 实际" in text
    assert "## 冲突与取舍" in text
    assert "GOAL_MISMATCH" in text
    assert "## 今日处方" in text
    assert "4.0 km" in text
    assert "## 未来 7 天" in text
    assert "2026-12-07" in text
    assert "未物化" in text


def test_render_brief_handles_missing_day():
    plan = load_plan()
    recovery = {"level": "unknown", "label": "未知", "reasons": ["没有数据"], "metrics": {}}
    brief = {
        "date": "2026-12-20",
        "plan": plan,
        "week": {},
        "recovery": recovery,
        "wellness": {},
        "load": {"available": False},
        "activities": [],
        "conflicts": [],
        "prescription": {"headline": "没有计划", "reasons": [], "garmin": [], "prescription": None},
    }
    text = render_brief(brief)
    assert "没有计划" in text
    assert "Garmin 没有为今天安排训练。" in text
    assert "没有本周计划。" in text


def test_render_week_vs_actual_marks_completed():
    plan = load_plan()
    recovery = recovery_status(amber_wellness(), Guardrails())
    prescription = build_prescription(plan, "2026-12-01", recovery, Guardrails(), recent_longest_km=15.33)
    brief = {
        "date": "2026-12-01",
        "plan": plan,
        "week": find_week(plan, "2026-12-01"),
        "recovery": recovery,
        "wellness": amber_wellness(),
        "load": {"available": False},
        "activities": [
            {
                "start_time_local": "2026-12-01T07:00:00.000",
                "name": "恢复跑",
                "activity_type": "running",
                "distance": 4.0,
                "average_heart_rate": 126,
            }
        ],
        "conflicts": [],
        "prescription": prescription,
    }
    text = render_brief(brief)
    assert "| 2026-12-01 | 周二 | 跑前激活1、基础训练 | 8.7 | 恢复跑 | 4.0 | 126 | 完成 |" in text


def test_render_brief_shows_sleep_architecture():
    """Duration and repair must both be visible; the old table showed only hours."""
    plan = load_plan()
    wellness = summarize_wellness(
        [
            {
                "calendar_date": "2026-11-30",
                "resting_heart_rate": 44,
                "sleeping_seconds": 6.75 * 3600,
                "sleep_score": 47,
                "sleep_awake_seconds": 90 * 60,
                "sleep_rem_seconds": 29 * 60,
                "sleep_deep_seconds": 69 * 60,
                "hrv_status": "BALANCED",
                "body_battery_at_wake": 90,
            }
        ]
    )
    recovery = recovery_status(wellness, Guardrails())
    assert recovery["level"] == "green"
    prescription = build_prescription(plan, "2026-12-01", recovery, Guardrails())
    text = render_brief(
        {
            "date": "2026-12-01",
            "plan": plan,
            "week": find_week(plan, "2026-12-01"),
            "recovery": recovery,
            "wellness": wellness,
            "load": {"available": False},
            "activities": [],
            "conflicts": [],
            "prescription": prescription,
        }
    )
    assert "## 恢复状态：绿灯" in text
    assert "### 睡眠结构：修复不足" in text
    assert "82%" in text  # efficiency
    assert "90 min" in text  # awake
    assert "7.2%" in text  # REM share
    assert "剂量封顶" in text


def test_week_vs_actual_follows_p1_overlay_and_todays_prescription():
    """The table must not contradict the headline.

    Regression: the brief said "轻松跑" at the top while this table showed
    "休息 / 按计划休息" for the same day, because the table read Garmin's raw
    plan and the prescription read the P1 overlay.
    """
    plan = load_plan()
    g = Guardrails(
        gate_test_date="2026-12-19",
        p1_sessions={"2026-12-01": "easy", "2026-12-02": "rest"},
    )
    recovery = recovery_status(amber_wellness(), g)
    prescription = build_prescription(plan, "2026-12-01", recovery, g)
    text = render_week_vs_actual(
        plan,
        find_week(plan, "2026-12-01"),
        [],
        g,
        today="2026-12-01",
        prescription=prescription,
    )
    # Today's row comes from the prescription, not from Garmin's workout names.
    assert "恢复跑（今日处方）" in text
    assert "今日待执行" in text
    # A P1 rest day is a scheduled outcome, not a missed session.
    assert "| 2026-12-02 | 周三 | 休息（P1） | - | - | - | - | 按计划休息 |" in text


def test_week_vs_actual_keeps_actual_activity_over_prescription():
    """Once a run exists, the row reports it instead of the planned decision."""
    plan = load_plan()
    g = Guardrails(p1_sessions={"2026-12-01": "easy"})
    recovery = recovery_status(amber_wellness(), g)
    prescription = build_prescription(plan, "2026-12-01", recovery, g)
    text = render_week_vs_actual(
        plan,
        find_week(plan, "2026-12-01"),
        [
            {
                "start_time_local": "2026-12-01T07:00:00.000",
                "name": "恢复跑",
                "activity_type": "running",
                "distance": 4.0,
                "average_heart_rate": 126,
            }
        ],
        g,
        today="2026-12-01",
        prescription=prescription,
    )
    assert "| 2026-12-01 | 周二 | 轻松跑（P1） | - | 恢复跑 | 4.0 | 126 | 完成 |" in text


def test_week_vs_actual_does_not_call_strength_a_completed_run():
    """A planned run is only satisfied by running, not by any activity.

    Regression: 12/14 was planned as an easy 6.5 km run, the athlete did a
    45-minute strength circuit and no running at all, and the table said 完成 --
    hiding a zero-running day inside a week whose volume was already over the
    cap.
    """
    plan = load_plan()
    g = Guardrails(p1_sessions={"2026-12-01": "easy"})
    recovery = recovery_status(amber_wellness(), g)
    prescription = build_prescription(plan, "2026-12-01", recovery, g)
    text = render_week_vs_actual(
        plan,
        find_week(plan, "2026-12-01"),
        [
            {
                "start_time_local": "2026-12-01T19:10:00.000",
                "name": "力量循环 6×3",
                "activity_type": "strength_training",
                "distance": 0.0,
                "average_heart_rate": 107,
            }
        ],
        g,
        today="2026-12-01",
        prescription=prescription,
    )
    assert "只做了力量" in text
    row = [line for line in text.splitlines() if line.startswith("| 2026-12-01 ")][0]
    assert "完成" not in row


def test_next_days_follow_p1_overlay_and_gate():
    """The 7-day table must show what will be run, not Garmin's raw rows."""
    plan = load_plan()
    g = Guardrails(
        gate_test_date="2026-12-19",
        p1_sessions={
            "2026-12-15": "easy",
            "2026-12-16": "rest",
            "2026-12-17": "quality",
        },
    )
    recovery = recovery_status(amber_wellness(), g)
    prescription = build_prescription(plan, "2026-12-14", recovery, g)
    text = render_brief(
        {
            "date": "2026-12-14",
            "plan": plan,
            "week": find_week(plan, "2026-12-01"),
            "recovery": recovery,
            "wellness": amber_wellness(),
            "load": {"available": False},
            "activities": [],
            "conflicts": [],
            "prescription": prescription,
            "guardrails": g,
        }
    )
    # P1-owned days replace Garmin's rows and targets.
    assert "| 2026-12-15 | 周二 | 轻松跑（P1） | HR≤133 | 5–6.5km |" in text
    assert "| 2026-12-16 | 周三 | 休息（P1） | - | - |" in text
    assert "| 2026-12-17 | 周四 | 阈值课（P1） | HR176–178 | 4×4min |" in text
    # The gate is named as the gate, not as Garmin's sprint.
    assert "| 2026-12-19 | 周六 | G1 闸门 | 10.0km/h ≤137 | 30:00 |" in text


def test_next_days_without_guardrails_keeps_garmin_rows():
    """No guardrails means plan-only mode; Garmin's rows are all there is."""
    text = render_brief(
        {
            "date": "2026-12-01",
            "plan": load_plan(),
            "week": find_week(load_plan(), "2026-12-01"),
            "recovery": {"level": "unknown", "label": "未知", "reasons": [], "metrics": {}},
            "wellness": {},
            "load": {"available": False},
            "activities": [],
            "conflicts": [],
            "prescription": {"headline": "无", "reasons": [], "garmin": [], "prescription": None},
        }
    )
    assert "冲刺训练" in text
