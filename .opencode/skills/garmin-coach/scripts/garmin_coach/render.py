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
from .race import format_time
from .rules import Guardrails, SEVERITY_ORDER


def _md_table(headers: List[str], rows: List[List[Any]]) -> str:
    lines = ["| " + " | ".join(headers) + " |", "|" + "|".join(["---"] * len(headers)) + "|"]
    for row in rows:
        lines.append("| " + " | ".join("" if v is None else str(v) for v in row) + " |")
    return "\n".join(lines)


def _pace(seconds: Optional[float]) -> str:
    return format_pace(seconds) if seconds else "-"


def _pace_from_sec(seconds: Optional[float]) -> str:
    if not seconds:
        return "-"
    seconds = int(round(float(seconds)))
    return "%d:%02d" % (seconds // 60, seconds % 60)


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
    guardrails = brief.get("guardrails")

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

    # Sleep architecture is the second axis: duration is above, repair is here.
    quality = recovery.get("sleep_quality") or {}
    if quality and quality.get("level") not in (None, "unknown"):
        q = quality.get("metrics") or {}
        lines.append("")
        lines.append("### 睡眠结构：%s" % (quality.get("label") or "-"))
        lines.append("")
        rows = []
        if q.get("score") is not None:
            streak = q.get("score_streak") or 0
            rows.append(
                ["睡眠分", "%s%s" % (q.get("score"), "（连续 %d 晚 <50）" % streak if streak >= 2 else "")]
            )
        if q.get("efficiency") is not None:
            rows.append(["睡眠效率", "%.0f%%" % q["efficiency"]])
        if q.get("awake_min") is not None:
            rows.append(["夜间觉醒", "%d min" % q["awake_min"]])
        if q.get("rem_pct") is not None:
            rows.append(["REM 占比", "%.1f%%" % q["rem_pct"]])
        if q.get("deep_pct") is not None:
            rows.append(["深睡占比", "%.1f%%" % q["deep_pct"]])
        if q.get("debt_hours") is not None:
            rows.append(
                [
                    "睡眠债",
                    "%.1f h / %s 天" % (q["debt_hours"], q.get("window_days") or "-"),
                ]
            )
        if rows:
            lines.append(_md_table(["指标", "数值"], rows))
        if quality.get("reasons"):
            lines.append("")
            for reason in quality["reasons"]:
                lines.append("- " + reason)
        if quality.get("dose_ceiling") == "reduced":
            lines.append("")
            lines.append(
                "- **剂量封顶**：睡眠修复不足，质量课最高 3×4min、长距离最高 %.0fkm；先补觉再谈强度。"
                % float(q.get("long_run_cap_km") or 16.0)
            )
    lines.append("")

    # Plan vs actual
    lines.append("## 本周计划 vs 实际")
    lines.append("")
    lines.append(render_week_vs_actual(plan, week, activities, guardrails, date_str, prescription))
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
    lines.append(_render_next_days(plan, date_str, days=7, guardrails=guardrails))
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
        lines.append("**闸门复测（G1）**")
        lines.append("")
        lines.append(
            _md_table(
                ["项目", "要求"],
                [
                    ["速度", "%.1f km/h（%s/km）" % (p.get("speed_kmh", 0), _pace(3600.0 / p.get("speed_kmh", 1)))],
                    ["时长", "%d 分钟" % p.get("duration_min", 0)],
                    ["绿灯", "≤%d bpm（折 22°C）" % p.get("hr_target", 0)],
                    ["黄灯", "%d–%d bpm：只开最低剂量" % (p.get("hr_target", 0) + 1, p.get("hr_amber", 0))],
                    ["红灯", "≥%d bpm：回轻松区，2–4 周后复测" % (p.get("hr_amber", 0) + 1)],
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
                    ["工作总量", "%d min" % p.get("work_min", 0)],
                    ["工作段心率", "目标 %d / 封顶 %d" % (p.get("hr_target", 0), p.get("hr_cap", 0))],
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


def render_race_plan(plan: Dict[str, Any]) -> str:
    """Render a race execution card from ``race.race_plan``."""
    titles = {"half": "半马", "10k": "10km", "5k": "5km"}
    title = titles.get(plan.get("distance"), plan.get("distance"))
    lines = ["## %s比赛执行卡（%.0f°C）" % (title, plan.get("temp_c", 0)), ""]
    lines.append(
        "- 配速区间：**%s**｜第一公里 ≤%s｜LTHR %.1f｜热调整 %+.1fs/km"
        % (
            plan.get("pace_label"),
            plan.get("first_km_cap_label"),
            plan.get("lthr", 0),
            plan.get("heat_delta_sec", 0),
        )
    )
    if plan.get("distance") == "half":
        lines.append(
            "- 心率：前半 ≤%d / 全程平均 ≤%d / 最高 ≤%d"
            % (plan.get("first_half_hr_cap", 0), plan.get("hr_cap", 0), plan.get("max_hr", 0))
        )
    else:
        lines.append(
            "- 心率：前半 ≤%d / 最高 ≤%d"
            % (plan.get("first_half_hr_cap", 0), plan.get("max_hr", 0))
        )
    lines.append("- %s" % plan.get("heat_note"))
    if plan.get("goal_sec"):
        lines.append(
            "- 目标 %s → 均配 %s%s"
            % (
                format_time(plan["goal_sec"]),
                _pace(plan.get("goal_pace_sec")),
                "" if plan.get("goal_feasible") is not False else "（快于今天区间，起跑不要追）",
            )
        )
    lines.append("")
    lines.append("| 分段 | 配速 | HR 上限 | 备注 |")
    lines.append("|---|---|---|---|")
    for seg in plan.get("segments") or []:
        lines.append(
            "| %s | %s | ≤%d | %s |"
            % (seg["label"], seg["pace_label"], seg["hr_cap"], seg["note"])
        )
    lines.append("")

    if plan.get("fueling"):
        lines.append("### 补给")
        lines.append("")
        for item in plan["fueling"]:
            lines.append("- " + item)
        lines.append("")

    if plan.get("abort_rules"):
        lines.append("### 中止规则")
        lines.append("")
        for item in plan["abort_rules"]:
            lines.append("- " + item)
        lines.append("")

    for warning in plan.get("warnings") or []:
        lines.append("> ⚠️ %s" % warning)
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def render_goals(entries: List[Dict[str, Any]], today: _dt.date) -> str:
    """Render ``gc.py goals``: dated race targets vs measured ability."""
    lines = ["# 比赛目标可行性 · %s" % today.isoformat(), ""]
    if not entries:
        lines.append("`guardrails.json` 的 `race_calendar` 是空的，没有排定的比赛。")
        lines.append("")
        lines.append("加一个比赛时写：")
        lines.append("")
        lines.append("```json")
        lines.append('"race_calendar": {')
        lines.append('  "2027-02-28": {"distance": "half", "goal_sec": 5940, "label": "1:39:00",')
        lines.append('                 "condition": "只在 2027-01-31 10K ≤43:30 时启用"}')
        lines.append("}")
        lines.append("```")
        return "\n".join(lines) + "\n"

    verdict_label = {
        "achievable": "✅ 可达",
        "stretch": "⚠️ 需要中间检查点",
        "unrealistic": "❌ 不可达",
        "unknown": "❔ 缺 PB",
    }
    rows = []
    for entry in entries:
        if entry.get("error"):
            rows.append([entry.get("race_date"), "-", "-", "-", "-", "❌ " + entry["error"]])
            continue
        rows.append(
            [
                entry["race_date"],
                "%d 天 / %.1f 周" % (entry["days"], entry["weeks"]),
                entry["goal_label"] + "（%s/km）" % _pace_from_sec(entry["goal_pace_sec"]),
                entry.get("required_10k_label") or "-",
                ("%.1f s/周 · %.2fx" % (entry["required_s_per_week"], entry["ratio"]))
                if entry.get("required_s_per_week") is not None
                else "-",
                verdict_label.get(entry["verdict"], entry["verdict"]),
            ]
        )
    lines.append(
        _md_table(
            ["比赛日", "剩余", "目标", "所需 10K", "所需速率 vs 历史", "判定"],
            rows,
        )
    )
    lines.append("")
    for entry in entries:
        if entry.get("error"):
            continue
        lines.append("## %s" % entry["race_date"])
        lines.append("")
        if entry.get("current_pb"):
            lines.append(
                "- 当前 PB：%s（%s），折 10K %s"
                % (
                    entry["current_pb"].get("time_label"),
                    entry["current_pb"].get("date"),
                    entry["current_pb"].get("as_10k_label"),
                )
            )
        if entry.get("predicted_label"):
            lines.append("- 按 PB 推算当日：%s" % entry["predicted_label"])
        lines.append(
            "- 目标 %s = %s/km；历史进步 %.1f 秒/周"
            % (entry["goal_label"], _pace_from_sec(entry["goal_pace_sec"]), entry["historical_s_per_week"])
        )
        for note in entry.get("notes") or []:
            lines.append("- " + note)
        if entry.get("condition"):
            lines.append("- 前置条件：%s" % entry["condition"])
        lines.append("")
    lines.append("> 判定用 10K 等效差 ÷ 剩余周数，再除以历史 3.7 秒/周：")
    lines.append("> ≤1.5x 可达，1.5–3x 需要中间检查点，>3x 不是执行目标是愿望。")
    return "\n".join(lines).rstrip() + "\n"


P1_DAY_LABELS = {
    "easy": "轻松跑",
    "quality": "阈值课",
    "long_run": "长距离",
    "strength": "力量",
    "rest": "休息",
}


def render_week_vs_actual(
    plan: Dict[str, Any],
    week: Dict[str, Any],
    activities: List[Dict[str, Any]],
    guardrails: Optional[Guardrails] = None,
    today: Optional[str] = None,
    prescription: Optional[Dict[str, Any]] = None,
) -> str:
    """Plan vs actual, with the *executed* plan rather than only Garmin's.

    A brief that says "轻松跑" at the top and "休息 / 按计划休息" for the same day
    in this table is not a rendering nit — it is the 8.11/8.14 defect again, the
    overlay living in the prescription layer while the report kept reading the
    raw plan.  So the table takes the P1 overlay and today's decision:

    * a ``p1_sessions`` entry rewrites the day's planned label, because P1 owns
      that day and Garmin's row is no longer what is being executed;
    * today's row shows the prescription decision, so the table cannot disagree
      with the headline above it.
    """
    if not week:
        return "没有本周计划。"
    by_date = {}  # type: Dict[str, List[Dict[str, Any]]]
    for activity in activities:
        date_str = str(activity.get("start_time_local") or "")[:10]
        by_date.setdefault(date_str, []).append(activity)

    p1_sessions = getattr(guardrails, "p1_sessions", None) or {}
    gate_date = getattr(guardrails, "gate_test_date", None)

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

        # P1 overlay: the day type P1 pinned, then today's live decision.
        p1_kind = p1_sessions.get(date_str)
        if gate_date and date_str == gate_date:
            p1_kind = "gate"
        if p1_kind:
            planned_names = [
                "G1 闸门" if p1_kind == "gate" else "%s（P1）" % P1_DAY_LABELS.get(p1_kind, p1_kind)
            ]
            # Garmin's kilometres belong to Garmin's session, which is no longer
            # what is being executed.  Only the gate has a known distance.
            planned_km = 5.0 if p1_kind == "gate" else 0.0

        is_today = bool(today and date_str == today)
        today_decision = (prescription or {}).get("decision") if is_today else None
        # Once something was actually run today, the prescription is history —
        # overriding the row with it would hide what the athlete really did.
        if is_today and today_decision and not actual:
            # Reuse the headline's own wording so the table cannot disagree with
            # the conclusion printed above it; the decision code is only the
            # fallback when a prescription has no headline.
            headline = str((prescription or {}).get("headline") or "").strip()
            label = headline.split("：")[0].split(":")[0].strip() if headline else ""
            if not label:
                label = {
                    "easy_run": "轻松跑",
                    "quality": "质量课",
                    "quality_reduced": "质量课（最低剂量）",
                    "long_run": "长距离",
                    "rest": "休息",
                    "gate_test": "G1 闸门",
                    "postpone_gate": "闸门顺延",
                    "downgrade": "降级轻松跑",
                    "completed": "已完成",
                    "strength": "力量",
                    "activation": "激活",
                }.get(today_decision, today_decision)
            planned_names = ["%s（今日处方）" % label]
            planned_km = float(((prescription or {}).get("prescription") or {}).get("distance_km") or 0)
            if today_decision == "gate_test":
                planned_km = 5.0  # 30 min at 10.0 km/h

        actual_names = [a.get("name") or a.get("activity_type") or "" for a in actual]
        actual_km = sum(float(a.get("distance") or 0) for a in actual)
        actual_hr = [a.get("average_heart_rate") for a in actual if a.get("average_heart_rate")]

        # "Any activity on a planned day" is not "the session was done".  12/14
        # was planned as an easy 6.5 km run, the athlete did a 45 min strength
        # circuit and no running at all, and the table called it 完成 — hiding
        # a zero-running day.  A planned *run* is only satisfied by running.
        planned_run = bool(planned_names) and any(
            label != "休息" and "力量" not in label and "闸门" not in label
            for label in planned_names
        )
        actual_run = any(
            str(a.get("activity_type") or "").startswith(("running", "track", "treadmill"))
            for a in actual
        )
        if planned_names and actual_names:
            if planned_run and not actual_run:
                status = "只做了力量"
            else:
                status = "完成"
        elif planned_names and not actual_names:
            if is_today and today_decision:
                status = "今日待执行"
            elif p1_kind == "rest":
                # P1 owns the day, so a rest day is a scheduled outcome, not a
                # missed session.
                status = "按计划休息"
            else:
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
    table = _md_table(["日期", "星期", "计划", "计划km", "实际", "实际km", "均HR", "状态"], rows)
    if p1_sessions or gate_date:
        table += (
            "\n\nP1 覆盖日的距离在当天处方里给出，这里不提前承诺具体公里数；"
            "闸门日按 30min × 10.0km/h 记 5.0km。"
        )
    return table


def _render_next_days(
    plan: Dict[str, Any],
    date_str: str,
    days: int = 7,
    start_offset: int = 1,
    guardrails: Optional[Guardrails] = None,
) -> str:
    """The next days as they will be *executed*, not as Garmin wrote them.

    Same defect as render_week_vs_actual: printing Garmin's raw rows next to a
    P1 prescription invites the athlete to run the wrong session.  A P1-pinned
    day or the gate replaces the row, and the Garmin target is only shown for
    days P1 does not own.
    """
    start = parse_date(date_str)
    if not start:
        return "-"
    start = start + _dt.timedelta(days=start_offset)
    p1_sessions = getattr(guardrails, "p1_sessions", None) or {}
    gate_date = getattr(guardrails, "gate_test_date", None)
    easy_target = "HR≤%d" % guardrails.easy_hr_cap if guardrails else "HR≤133"
    long_target = "HR≤%d" % guardrails.long_run_hr_cap if guardrails else "HR≤146"
    rows = []
    for offset in range(days):
        day = start + _dt.timedelta(days=offset)
        key = day.isoformat()
        p1_kind = p1_sessions.get(key)
        if gate_date and key == gate_date:
            p1_kind = "gate"
        if p1_kind:
            label = "G1 闸门" if p1_kind == "gate" else "%s（P1）" % P1_DAY_LABELS.get(p1_kind, p1_kind)
            if p1_kind == "gate":
                rows.append([key, weekday_cn(day), label, "10.0km/h ≤137", "30:00"])
            elif p1_kind == "rest":
                rows.append([key, weekday_cn(day), label, "-", "-"])
            elif p1_kind == "long_run":
                rows.append([key, weekday_cn(day), label, long_target, "16–20km"])
            elif p1_kind == "quality":
                rows.append([key, weekday_cn(day), label, "HR176–178", "4×4min"])
            elif p1_kind == "strength":
                rows.append([key, weekday_cn(day), label, "-", "30–40min"])
            else:
                rows.append([key, weekday_cn(day), label, easy_target, "5–6.5km"])
            continue
        day_data = find_day(plan, key)
        if not day_data:
            rows.append([key, weekday_cn(day), "未物化", "-", "-"])
            continue
        if day_data.get("rest_day"):
            rows.append([key, weekday_cn(day), "休息", "-", "-"])
            continue
        for w in day_data.get("workouts") or []:
            rows.append(
                [
                    key,
                    weekday_cn(day),
                    w.get("name"),
                    w.get("target_label") or "-",
                    w.get("duration_label"),
                ]
            )
    return _md_table(["日期", "星期", "安排", "目标", "时长"], rows)
