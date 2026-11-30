"""Markdown rendering for the Garmin Coach skill.

The renderer is deliberately plain: tables and short sentences that survive
copy/paste into chat, GitHub, or a terminal.  The agent may rewrite the prose,
but the numbers and the conflict list come straight from the normalized plan.
"""
from __future__ import annotations

import datetime as _dt
from typing import Any, Dict, List, Optional

from .model import (
    find_day,
    find_week,
    format_duration,
    format_pace,
    iter_workouts,
    parse_date,
    weekday_cn,
)
from .rules import Guardrails, SEVERITY_ORDER


def _md_table(headers: List[str], rows: List[List[Any]]) -> str:
    lines = ["| " + " | ".join(headers) + " |", "|" + "|".join(["---"] * len(headers)) + "|"]
    for row in rows:
        lines.append("| " + " | ".join("" if v is None else str(v) for v in row) + " |")
    return "\n".join(lines)


def _pace(seconds: Optional[float]) -> str:
    return format_pace(seconds) if seconds else "-"


def _workout_line(workout: Dict[str, Any]) -> str:
    bits = [workout.get("name") or "未命名"]
    if workout.get("target_label"):
        bits.append(workout["target_label"])
    if workout.get("duration_label") and workout["duration_label"] != "-":
        bits.append(workout["duration_label"])
    if workout.get("effect_label") and workout["effect_label"] != "无":
        bits.append(workout["effect_label"])
    return " · ".join(bits)


def render_plan(plan: Dict[str, Any], today: Optional[str] = None) -> str:
    meta = plan.get("plan") or {}
    goal = meta.get("goal") or {}
    lines = ["# %s · Garmin Coach" % (meta.get("name") or "训练计划"), ""]

    rows = [
        ["计划 ID", meta.get("id")],
        ["类型", "%s / %s / %s" % (meta.get("category"), meta.get("level"), meta.get("version"))],
        ["周期", "%s → %s（%s 周）" % (meta.get("start_date"), meta.get("end_date"), meta.get("duration_weeks"))],
        ["频率", "每周 %s 次" % meta.get("avg_weekly_workouts")],
        ["状态", meta.get("status")],
    ]
    if goal:
        rows.append(
            [
                "目标",
                "%s（%s，%s/km）· %s"
                % (
                    goal.get("time_label"),
                    goal.get("distance_km"),
                    goal.get("pace_label"),
                    goal.get("event_name"),
                ),
            ]
        )
    lines.append(_md_table(["项目", "值"], rows))
    lines.append("")

    phases = meta.get("phases") or []
    if phases:
        lines.append("## 阶段")
        lines.append("")
        lines.append(
            _md_table(
                ["阶段", "起", "止", "状态"],
                [
                    [
                        phase.get("label"),
                        phase.get("start_date"),
                        phase.get("end_date"),
                        "当前" if phase.get("current") else "",
                    ]
                    for phase in phases
                ],
            )
        )
        lines.append("")

    weeks = plan.get("weeks") or []
    if weeks:
        lines.append("## 已物化的周")
        lines.append("")
        lines.append(
            _md_table(
                ["周", "起止", "阶段", "跑步", "力量", "质量课", "跑量(km)"],
                [
                    [
                        "第 %s 周" % week.get("week_index") if week.get("week_index") is not None else "-",
                        "%s → %s" % (week.get("start"), week.get("end")),
                        week.get("phase_label") or "-",
                        week.get("running_sessions"),
                        week.get("strength_sessions"),
                        week.get("quality_sessions"),
                        week.get("running_km"),
                    ]
                    for week in weeks
                ],
            )
        )
        lines.append("")

    if today:
        lines.append(render_day(plan, today))
        lines.append("")

    if plan.get("warnings"):
        lines.append("## 数据说明")
        lines.append("")
        for warning in plan["warnings"]:
            lines.append("- " + warning)
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def render_day(plan: Dict[str, Any], date_str: str) -> str:
    day = find_day(plan, date_str)
    day_date = parse_date(date_str)
    title = "## %s %s" % (date_str, weekday_cn(day_date) if day_date else "")
    if not day:
        return title + "\n\nGarmin 没有为这一天物化课表。\n"
    lines = [title, ""]
    if day.get("rest_day"):
        lines.append("**休息日**（Garmin 强制休息 / 减量周休息）")
        lines.append("")
        return "\n".join(lines)

    for workout in day.get("workouts") or []:
        lines.append("### %s（%s）" % (workout.get("name"), workout.get("sport_label")))
        lines.append("")
        rows = [
            ["时长", workout.get("duration_label")],
            ["目标", workout.get("target_label") or "-"],
            ["性质", workout.get("effect_label")],
            ["Garmin 短语", workout.get("phrase_label")],
            ["预计距离", "%.2f km" % float(workout.get("projected_distance_km") or 0)],
        ]
        lines.append(_md_table(["项目", "值"], rows))
        if workout.get("summary"):
            lines.append("")
            lines.append("**结构**：%s" % workout["summary"])
        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def render_week(plan: Dict[str, Any], date_str: str) -> str:
    week = find_week(plan, date_str)
    if not week:
        return "## 本周\n\nGarmin 没有为这一周物化课表。\n"
    lines = [
        "## 第 %s 周 · %s → %s（%s）" % (week.get("week_index"), week.get("start"), week.get("end"), week.get("phase_label") or "-"),
        "",
    ]
    rows = []
    for offset in range(7):
        start = parse_date(week.get("start"))
        day = start + _dt.timedelta(days=offset) if start else None
        date_str_day = day.isoformat() if day else ""
        day_data = find_day(plan, date_str_day)
        if not day_data:
            rows.append([date_str_day, weekday_cn(day) if day else "", "未安排", "-", "-", "-"])
            continue
        if day_data.get("rest_day"):
            rows.append([date_str_day, weekday_cn(day) if day else "", "休息", "-", "-", "-"])
            continue
        for workout in day_data.get("workouts") or []:
            rows.append(
                [
                    date_str_day,
                    weekday_cn(day) if day else "",
                    workout.get("name"),
                    workout.get("target_label") or "-",
                    workout.get("duration_label"),
                    workout.get("effect_label"),
                ]
            )
    lines.append(_md_table(["日期", "星期", "安排", "配速/目标", "时长", "性质"], rows))
    lines.append("")
    lines.append(
        "本周：跑步 %d 次 / %.1fkm；力量 %d 次；质量课 %d 次；休息 %d 天。"
        % (
            week.get("running_sessions") or 0,
            float(week.get("running_km") or 0),
            week.get("strength_sessions") or 0,
            week.get("quality_sessions") or 0,
            week.get("rest_days") or 0,
        )
    )
    return "\n".join(lines).rstrip() + "\n"


def render_brief(brief: Dict[str, Any]) -> str:
    date_str = brief.get("date")
    plan = brief.get("plan") or {}
    meta = plan.get("plan") or {}
    recovery = brief.get("recovery") or {}
    prescription = brief.get("prescription") or {}
    conflicts = brief.get("conflicts") or []
    week = brief.get("week") or {}
    wellness = brief.get("wellness") or {}
    load = brief.get("load") or {}
    activities = brief.get("activities") or []

    day_date = parse_date(date_str)
    lines = [
        "# Garmin Coach 日报 · %s %s" % (date_str, weekday_cn(day_date) if day_date else ""),
        "",
        "> %s · 第 %s 周 · %s" % (meta.get("name"), week.get("week_index"), week.get("phase_label") or "-"),
        "",
        "## 今日结论",
        "",
        "**%s**" % (prescription.get("headline") or "无结论"),
        "",
    ]
    if prescription.get("reasons"):
        for reason in prescription["reasons"]:
            lines.append("- " + reason)
        lines.append("")

    # Garmin schedule
    lines.append("## Garmin 今天安排")
    lines.append("")
    garmin = prescription.get("garmin") or []
    if garmin:
        lines.append(
            _md_table(
                ["课", "类型", "时长", "目标", "性质"],
                [
                    [w.get("name"), w.get("sport"), w.get("duration"), w.get("target") or "-", w.get("effect")]
                    for w in garmin
                ],
            )
        )
        for w in garmin:
            if w.get("summary"):
                lines.append("")
                lines.append("- **%s 结构**：%s" % (w.get("name"), w.get("summary")))
    else:
        lines.append("Garmin 没有为今天安排训练。")
    lines.append("")

    # Recovery
    lines.append("## 恢复状态：%s" % (recovery.get("label") or "未知"))
    lines.append("")
    metrics = recovery.get("metrics") or {}
    lines.append(
        _md_table(
            ["指标", "数值"],
            [
                ["数据日期", wellness.get("date")],
                ["晨起 RHR", metrics.get("rhr")],
                ["昨晚睡眠", "%.1f h" % metrics["sleep_hours"] if metrics.get("sleep_hours") is not None else "-"],
                ["近 3 晚平均", "%.1f h" % metrics["sleep_3d_avg"] if metrics.get("sleep_3d_avg") is not None else "-"],
                ["Body Battery 起床", metrics.get("bb_wake")],
                ["HRV 状态", metrics.get("hrv_status")],
            ],
        )
    )
    if recovery.get("reasons"):
        lines.append("")
        for reason in recovery["reasons"]:
            lines.append("- " + reason)
    lines.append("")

    # Plan vs actual
    lines.append("## 本周计划 vs 实际")
    lines.append("")
    lines.append(render_week_vs_actual(plan, week, activities))
    lines.append("")

    # Conflicts
    lines.append("## 冲突与取舍")
    lines.append("")
    if conflicts:
        lines.append(
            _md_table(
                ["级别", "代码", "日期", "说明", "建议"],
                [
                    [
                        {"critical": "🔴", "warn": "🟡", "info": "ℹ️"}.get(c.get("severity"), c.get("severity")),
                        c.get("code"),
                        c.get("date") or "-",
                        c.get("detail"),
                        c.get("recommendation"),
                    ]
                    for c in conflicts
                ],
            )
        )
    else:
        lines.append("没有检测到计划与 P1 约束的冲突。")
    lines.append("")

    # Prescription
    lines.append("## 今日处方")
    lines.append("")
    lines.append(_render_prescription(prescription))
    lines.append("")

    # Load
    if load.get("available"):
        lines.append("## 负荷")
        lines.append("")
        lines.append(
            _md_table(
                ["窗口", "次数", "跑量(km)", "负荷"],
                [
                    ["近 7 天", load.get("sessions_7d"), load.get("running_km_7d"), load.get("load_7d")],
                    ["近 28 天", load.get("sessions_28d"), load.get("running_km_28d"), load.get("load_28d")],
                ],
            )
        )
        lines.append("")
        lines.append("- ACWR：%s" % (load.get("acwr") if load.get("acwr") is not None else "无数据"))
        lines.append("")

    # Next 7 days
    lines.append("## 未来 7 天（仅 Garmin 已物化部分）")
    lines.append("")
    lines.append(_render_next_days(plan, date_str, days=7))
    lines.append("")

    # Data notes
    lines.append("## 数据说明")
    lines.append("")
    lines.append("- Garmin 自适应计划只物化当前周与下一周；更远的课表不存在，不能外推。")
    lines.append("- 配速目标来自 Garmin `pace.zone`（m/s），已换算为 min/km；心率必须用胸带。")
    lines.append("- 本地活动与健康数据来自 pbRun SQLite（只读）。")
    if plan.get("fetched_at"):
        lines.append("- 计划抓取时间：%s" % plan["fetched_at"])
    lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def _render_prescription(prescription: Dict[str, Any]) -> str:
    p = prescription.get("prescription") or {}
    if not p:
        return "无具体处方。"
    kind = p.get("type")
    lines = []
    if kind == "gate_test":
        lines.append("**闸门复测**")
        lines.append("")
        lines.append(
            _md_table(
                ["项目", "要求"],
                [
                    ["速度", "%.1f km/h" % p.get("speed_kmh", 0)],
                    ["时长", "%d 分钟" % p.get("duration_min", 0)],
                    ["心率目标", "≤%d bpm（折 22°C）" % p.get("hr_target", 0)],
                ],
            )
        )
        lines.append("")
        for item in p.get("protocol") or []:
            lines.append("- " + item)
    elif kind in ("easy_run", "long_run"):
        lines.append(
            _md_table(
                ["项目", "处方"],
                [
                    ["距离", "%.1f km" % float(p.get("distance_km") or 0)],
                    ["配速", p.get("pace_range") or "-"],
                    ["心率上限", "≤%d bpm" % p.get("hr_cap", 0)],
                    ["步频", p.get("cadence") or "-"],
                ],
            )
        )
        lines.append("")
        for note in p.get("notes") or []:
            lines.append("- " + note)
    elif kind == "quality":
        lines.append(
            _md_table(
                ["项目", "处方"],
                [
                    ["结构", p.get("structure") or "-"],
                    ["Garmin 目标", p.get("target_label") or "-"],
                    ["心率上限", "≤%d bpm" % p.get("hr_cap", 0)],
                    ["步频", p.get("cadence") or "-"],
                ],
            )
        )
        lines.append("")
        for note in p.get("notes") or []:
            lines.append("- " + note)
    elif kind == "strength":
        lines.append("**力量课（30–40min）**")
        lines.append("")
        for exercise in p.get("exercises") or []:
            lines.append("- " + exercise)
        lines.append("")
        for note in p.get("notes") or []:
            lines.append("- " + note)
    elif kind == "activation":
        lines.append("**跑前激活（5–10min）**")
        lines.append("")
        for note in p.get("notes") or []:
            lines.append("- " + note)
    elif kind == "rest":
        lines.append("**休息**")
        lines.append("")
        for note in p.get("notes") or []:
            lines.append("- " + note)
    else:
        lines.append(str(p))
    return "\n".join(lines)


def render_week_vs_actual(plan: Dict[str, Any], week: Dict[str, Any], activities: List[Dict[str, Any]]) -> str:
    if not week:
        return "没有本周计划。"
    by_date = {}  # type: Dict[str, List[Dict[str, Any]]]
    for activity in activities:
        date_str = str(activity.get("start_time_local") or "")[:10]
        by_date.setdefault(date_str, []).append(activity)

    rows = []
    start = parse_date(week.get("start"))
    for offset in range(7):
        day = start + _dt.timedelta(days=offset) if start else None
        date_str = day.isoformat() if day else ""
        day_plan = find_day(plan, date_str)
        actual = by_date.get(date_str, [])
        planned_names = []
        planned_km = 0.0
        if day_plan:
            if day_plan.get("rest_day"):
                planned_names = ["休息"]
            else:
                for w in day_plan.get("workouts") or []:
                    planned_names.append(w.get("name") or "")
                    planned_km += float(w.get("projected_distance_km") or 0)
        actual_names = [a.get("name") or a.get("activity_type") or "" for a in actual]
        actual_km = sum(float(a.get("distance") or 0) for a in actual)
        actual_hr = [a.get("average_heart_rate") for a in actual if a.get("average_heart_rate")]
        if planned_names and actual_names:
            status = "完成"
        elif planned_names and not actual_names:
            status = "未完成" if planned_names != ["休息"] else "按计划休息"
        elif actual_names and not planned_names:
            status = "额外训练"
        else:
            status = "-"
        rows.append(
            [
                date_str,
                weekday_cn(day) if day else "",
                "、".join(planned_names) or "-",
                "%.1f" % planned_km if planned_km else "-",
                "、".join(actual_names) or "-",
                "%.1f" % actual_km if actual_km else "-",
                ("%d" % (sum(actual_hr) / len(actual_hr))) if actual_hr else "-",
                status,
            ]
        )
    return _md_table(["日期", "星期", "计划", "计划km", "实际", "实际km", "均HR", "状态"], rows)


def _render_next_days(plan: Dict[str, Any], date_str: str, days: int = 7, start_offset: int = 1) -> str:
    start = parse_date(date_str)
    if not start:
        return "-"
    start = start + _dt.timedelta(days=start_offset)
    rows = []
    for offset in range(days):
        day = start + _dt.timedelta(days=offset)
        day_data = find_day(plan, day.isoformat())
        if not day_data:
            rows.append([day.isoformat(), weekday_cn(day), "未物化", "-", "-"])
            continue
        if day_data.get("rest_day"):
            rows.append([day.isoformat(), weekday_cn(day), "休息", "-", "-"])
            continue
        for w in day_data.get("workouts") or []:
            rows.append(
                [
                    day.isoformat(),
                    weekday_cn(day),
                    w.get("name"),
                    w.get("target_label") or "-",
                    w.get("duration_label"),
                ]
            )
    return _md_table(["日期", "星期", "安排", "目标", "时长"], rows)
