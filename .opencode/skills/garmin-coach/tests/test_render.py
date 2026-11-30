import datetime as dt
import json

from conftest import FIXTURES
from garmin_coach.db import summarize_wellness
from garmin_coach.model import find_day, find_week, normalize_plan
from garmin_coach.render import render_brief, render_day, render_plan, render_week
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
