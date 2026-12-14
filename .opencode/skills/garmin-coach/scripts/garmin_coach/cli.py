"""Command-line entry point for the Garmin Coach skill.

Commands
  fetch    pull the active adaptive plan + workout details into the cache
  plan     render the plan overview
  today    render one day (default: today)
  week     render the current week
  brief    merge plan + local wellness/activities + P1 rules
  diff     plan vs actual for the current week
  doctor   connectivity / cache / database health check
  history  list daily plan snapshots (and optionally diff the last two)
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import sys
import traceback
from pathlib import Path
from typing import Any, Dict, List, Optional

from .api import GarminCoachAPI
from .cache import WorkoutCache, cache_dir, read_json, save_snapshot, write_json_atomic, write_text_atomic
from .cdp import APIError, CDPError, CDPUnavailable, GarminCDP, SessionExpired
from .db import Database, summarize_wellness
from .model import find_day, find_week, format_duration, iter_workouts, normalize_plan, parse_date
from .race import assess_race_goal, format_time, race_plan, riegel_equivalent
from .render import (
    render_brief,
    render_day,
    render_goals,
    render_plan,
    render_race_plan,
    render_week,
    render_week_vs_actual,
)
from .rules import Guardrails, build_prescription, detect_conflicts, recovery_status


def _today(args: argparse.Namespace) -> _dt.date:
    if getattr(args, "date", None):
        return _dt.date.fromisoformat(args.date)
    return _dt.date.today()


def _load_plan(args: argparse.Namespace) -> Dict[str, Any]:
    path = cache_dir(args.cache_dir) / "plan.json"
    plan = read_json(path)
    if not isinstance(plan, dict):
        raise SystemExit("没有缓存的计划。先运行: gc.py fetch")
    return plan


def _plan_age_hours(plan: Dict[str, Any]) -> Optional[float]:
    fetched = plan.get("fetched_at")
    if not fetched:
        return None
    try:
        then = _dt.datetime.fromisoformat(fetched)
        return (_dt.datetime.now() - then).total_seconds() / 3600.0
    except Exception:
        return None


def _print_json(payload: Any) -> None:
    json.dump(payload, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")


# ---------------------------------------------------------------------- fetch
def cmd_fetch(args: argparse.Namespace) -> int:
    today = _today(args)
    root = cache_dir(args.cache_dir)
    cdp = GarminCDP(cdp_url=args.cdp)
    try:
        api = GarminCoachAPI(cdp)
        if args.plan_id:
            plan_meta = {"trainingPlanId": args.plan_id}
            plan_id = args.plan_id
        else:
            plan_meta = api.active_plan(today=today)
            if not plan_meta:
                raise SystemExit("Garmin 账号里没有找到训练计划。")
            plan_id = int(plan_meta["trainingPlanId"])

        raw_plan = api.plan_detail(plan_id)
        events = api.plan_events(plan_id)

        tasks = raw_plan.get("taskList") or []
        start = today - _dt.timedelta(days=1)
        end = today + _dt.timedelta(days=args.days)
        selected = tasks
        if not args.all:
            selected = [t for t in tasks if _in_window(t, start, end)]
            if not selected:
                selected = tasks  # never hide the only materialised week

        cache = WorkoutCache(root, ttl_hours=args.ttl)
        details = {}
        hits = 0
        fetched = 0
        for task in selected:
            meta = task.get("taskWorkout") or {}
            if meta.get("restDay"):
                continue
            uuid = meta.get("workoutUuid")
            if not uuid:
                continue
            cached = None if args.refresh else cache.get(uuid)
            if cached is not None:
                details[uuid] = cached
                hits += 1
                continue
            payload = api.workout_optional(uuid)
            if payload is not None:
                cache.put(uuid, payload)
                details[uuid] = payload
                fetched += 1

        normalized = normalize_plan(raw_plan, events, details)
        write_json_atomic(root / "raw" / "plan_fbt.json", raw_plan)
        write_json_atomic(root / "raw" / "events.json", events)
        write_json_atomic(root / "plan.json", normalized)
        snapshot = save_snapshot(root, today.isoformat(), normalized)

        if args.json:
            _print_json(
                {
                    "plan_id": plan_id,
                    "plan_name": normalized["plan"]["name"],
                    "tasks": len(tasks),
                    "selected": len(selected),
                    "workout_details": len(details),
                    "cache_hits": hits,
                    "fetched": fetched,
                    "plan_file": str(root / "plan.json"),
                    "snapshot": str(snapshot),
                }
            )
            return 0

        meta = normalized["plan"]
        print("Garmin Coach: %s (%s)" % (meta.get("name"), plan_id))
        print("阶段: %s" % (meta.get("current_phase", {}) or {}).get("label", "-"))
        if normalized.get("days"):
            print(
                "已物化: %s → %s（%d 天，%d 节课）"
                % (
                    normalized["days"][0]["date"],
                    normalized["days"][-1]["date"],
                    len(normalized["days"]),
                    sum(len(d["workouts"]) for d in normalized["days"]),
                )
            )
        print("课表详情: %d 份（缓存命中 %d，新抓 %d）" % (len(details), hits, fetched))
        print("缓存: %s" % (root / "plan.json"))
        print("快照: %s" % snapshot)
        for warning in normalized.get("warnings") or []:
            print("注意: %s" % warning)
        return 0
    finally:
        cdp.close()


def _in_window(task: Dict[str, Any], start: _dt.date, end: _dt.date) -> bool:
    day = parse_date(task.get("calendarDate"))
    return bool(day and start <= day <= end)


# ----------------------------------------------------------------------- show
def cmd_plan(args: argparse.Namespace) -> int:
    plan = _load_plan(args)
    if args.json:
        _print_json(plan)
        return 0
    sys.stdout.write(render_plan(plan, today=args.date))
    return 0


def cmd_today(args: argparse.Namespace) -> int:
    plan = _load_plan(args)
    date_str = _today(args).isoformat()
    if args.json:
        day = find_day(plan, date_str)
        _print_json({"date": date_str, "day": day})
        return 0
    sys.stdout.write(render_day(plan, date_str))
    return 0


def cmd_week(args: argparse.Namespace) -> int:
    plan = _load_plan(args)
    date_str = _today(args).isoformat()
    if args.json:
        _print_json({"date": date_str, "week": find_week(plan, date_str)})
        return 0
    sys.stdout.write(render_week(plan, date_str))
    return 0


# ---------------------------------------------------------------------- brief
def cmd_brief(args: argparse.Namespace) -> int:
    plan = _load_plan(args)
    today = _today(args)
    date_str = today.isoformat()
    guardrails = Guardrails.from_dict(read_json(cache_dir(args.cache_dir) / "guardrails.json", default=None))

    db = Database(args.db)
    wellness_rows = db.wellness(days=14, end_date=today)
    wellness = summarize_wellness(wellness_rows)
    load = db.load_summary(as_of=_dt.datetime.combine(today, _dt.time(23, 59, 59)))
    activities = db.activities(days=7, end_date=today)
    # GPS half marathons land between 21.0 and 21.3 km; a 50 m window misses
    # every real race in this database (21.172 / 21.254 / 21.289).
    half_pb = db.personal_best(21.0975, tolerance_km=0.3)
    ten_k_pb = db.personal_best(10.0, tolerance_km=0.2)
    vo2max = db.latest_vo2max()
    recent_longest = db.longest_run(days=28, end_date=today)
    # Quality spacing must be judged on what was actually run, not only on what
    # the plan still remembers (Garmin materializes two weeks at a time).
    last_quality_activity = db.last_quality_run(before=today)

    recovery = recovery_status(wellness, guardrails)
    week = find_week(plan, date_str) or {}
    # `recent_weekly` is the P1 planning baseline used by the long-run
    # prescription: a single cutback week must not collapse the long-run cap,
    # so it takes the larger of the acute week and the 28-day average.
    recent_weekly = None
    if load.get("available"):
        recent_weekly = max(
            float(load.get("running_km_7d") or 0.0),
            float(load.get("running_km_28d") or 0.0) / 4.0,
        ) or None
    if week.get("running_km"):
        recent_weekly = max(recent_weekly or 0.0, float(week.get("running_km") or 0.0))

    # Volume conflicts are judged on the calendar week (Mon-Sun), because the
    # 200 km/month and 46 km/week caps are calendar-week rules.  A rolling
    # 7-day sum mixes two weeks and overstates the current one.  Map every
    # materialized week, clamped to today so a replayed past brief is honest.
    actual_week_km: Dict[str, float] = {}
    for plan_week in plan.get("weeks") or []:
        start_s, end_s = plan_week.get("start"), plan_week.get("end")
        if not start_s or not end_s:
            continue
        start_d = _dt.date.fromisoformat(str(start_s))
        if start_d > today:
            continue
        end_d = min(_dt.date.fromisoformat(str(end_s)), today)
        actual_week_km[str(start_s)] = db.weekly_km(start_d, end_d)
    db.close()
    conflicts = detect_conflicts(
        plan,
        wellness,
        guardrails,
        current_half_pb=half_pb,
        today=today,
        recent_longest_km=recent_longest,
        actual_weekly_km=actual_week_km,
        current_10k_pb=ten_k_pb,
    )
    actual_today = [a for a in activities if str(a.get("start_time_local") or "")[:10] == date_str]
    prescription = build_prescription(
        plan,
        date_str,
        recovery,
        guardrails,
        actual_activities=actual_today,
        recent_longest_km=recent_longest,
        recent_weekly_km=recent_weekly,
        last_quality_activity=last_quality_activity,
    )

    brief = {
        "date": date_str,
        "generated_at": _dt.datetime.now().isoformat(timespec="seconds"),
        "plan": plan,
        "week": week,
        "recovery": recovery,
        "wellness": wellness,
        "load": load,
        "activities": activities,
        "half_pb": half_pb,
        "vo2max": vo2max,
        "recent_longest_km": recent_longest,
        "recent_weekly_km": recent_weekly,
        "conflicts": conflicts,
        "prescription": prescription,
        "guardrails": guardrails,
        "plan_age_hours": _plan_age_hours(plan),
    }

    markdown = render_brief(brief)
    write_text_atomic(cache_dir(args.cache_dir) / "brief" / ("%s.md" % date_str), markdown)
    if args.json:
        _print_json(brief)
        return 0
    if brief["plan_age_hours"] is not None and brief["plan_age_hours"] > args.stale_hours:
        sys.stderr.write(
            "警告: 计划缓存已 %.1f 小时未更新；建议先运行 gc.py fetch。\n" % brief["plan_age_hours"]
        )
    sys.stdout.write(markdown)
    return 0


# ----------------------------------------------------------------------- diff
def cmd_diff(args: argparse.Namespace) -> int:
    plan = _load_plan(args)
    today = _today(args)
    week = find_week(plan, today.isoformat())
    db = Database(args.db)
    activities = db.activities(days=7, end_date=today)
    db.close()
    if args.json:
        _print_json({"date": today.isoformat(), "week": week, "activities": activities})
        return 0
    print("## 本周计划 vs 实际")
    print("")
    print(render_week_vs_actual(plan, week or {}, activities))
    return 0


# ----------------------------------------------------------------------- race
def _parse_time(value: str) -> int:
    parts = str(value).strip().split(":")
    try:
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
        if len(parts) == 2:
            return int(parts[0]) * 60 + int(parts[1])
        return int(float(parts[0]))
    except (TypeError, ValueError):
        raise SystemExit("无法解析目标时间: %s（用 1:43:00 或 20:00）" % value)


def cmd_race(args: argparse.Namespace) -> int:
    goal = _parse_time(args.goal) if args.goal else None
    guardrails = Guardrails.from_dict(read_json(cache_dir(args.cache_dir) / "guardrails.json", default=None))
    # Use the measured half PB when it exists, so the ability band moves with
    # the athlete.  A frozen band made 1:39 permanently "infeasible".
    pb_half = None
    db = Database(args.db)
    pb = db.personal_best(21.0975, tolerance_km=0.3)
    db.close()
    if pb and pb.get("duration_sec"):
        pb_half = float(pb["duration_sec"])
    plan = race_plan(args.distance, args.temp, goal, guardrails, pb_half_sec=pb_half)
    if args.json:
        _print_json(plan)
        return 0
    sys.stdout.write(render_race_plan(plan))
    return 0


def cmd_goals(args: argparse.Namespace) -> int:
    """Judge every planned race against the current PB and measured progress."""
    today = _today(args)
    guardrails = Guardrails.from_dict(read_json(cache_dir(args.cache_dir) / "guardrails.json", default=None))
    db = Database(args.db)
    half_pb = db.personal_best(21.0975, tolerance_km=0.3)
    ten_k_pb = db.personal_best(10.0, tolerance_km=0.2)
    five_k_pb = db.personal_best(5.0, tolerance_km=0.2)
    db.close()

    by_distance = {"half": half_pb, "10k": ten_k_pb, "5k": five_k_pb}
    # The gap must be measured on one scale.  `assess_race_goal` converts the
    # goal into a required 10K (gap subtracted), so the current ability has to
    # be a 10K too: using the half PB here would subtract the endurance gap
    # twice and inflate the verdict.  Take the fastest 10K-equivalent instead.
    basis = None
    basis_label = None
    for distance, pb in by_distance.items():
        if not pb or not pb.get("duration_sec"):
            continue
        km = {"half": 21.0975, "10k": 10.0, "5k": 5.0}[distance]
        as_10k = riegel_equivalent(float(pb["duration_sec"]), float(pb.get("distance_km") or km), 10.0)
        if basis is None or as_10k < basis[0]:
            basis = (as_10k, pb, distance)
            basis_label = distance
    basis_pb = basis[1] if basis else None

    entries = []
    for date_str, entry in sorted((guardrails.race_calendar or {}).items()):
        race_date = parse_date(date_str)
        if not race_date:
            continue
        days = (race_date - today).days
        if days < 0:
            continue
        distance = entry.get("distance") or "half"
        goal_sec = entry.get("goal_sec")
        if not goal_sec:
            continue
        try:
            verdict = assess_race_goal(
                goal_sec, distance, race_date, today, basis_pb, guardrails
            )
        except ValueError as exc:
            entries.append({"race_date": date_str, "error": str(exc)})
            continue
        verdict["condition"] = entry.get("condition")
        verdict["days"] = days
        verdict["basis_distance"] = basis_label
        entries.append(verdict)

    if args.json:
        _print_json({"today": today.isoformat(), "basis": basis_label, "races": entries})
        return 0
    sys.stdout.write(render_goals(entries, today))
    return 0


def cmd_equiv(args: argparse.Namespace) -> int:
    time_sec = _parse_time(args.time)
    distances = {"5k": 5.0, "10k": 10.0, "half": 21.0975}
    from_km = distances[args.from_distance]
    to_km = distances[args.to_distance]
    equivalent = riegel_equivalent(time_sec, from_km, to_km)
    payload = {
        "from_distance": args.from_distance,
        "from_time_sec": time_sec,
        "from_time_label": format_time(time_sec),
        "from_pace_sec": round(time_sec / from_km, 1),
        "to_distance": args.to_distance,
        "to_time_sec": round(equivalent, 1),
        "to_time_label": format_time(equivalent),
        "to_pace_sec": round(equivalent / to_km, 1),
        "exponent": 1.06,
    }
    if args.json:
        _print_json(payload)
        return 0
    print(
        "%s %s → %s %s（均配 %s）"
        % (
            args.from_distance,
            payload["from_time_label"],
            args.to_distance,
            payload["to_time_label"],
            _pace_from_sec(payload["to_pace_sec"]),
        )
    )
    print("Riegel 1.06 只作等效校验，不能直接当比赛配速。")
    return 0


def _pace_from_sec(seconds: float) -> str:
    seconds = int(round(seconds))
    return "%d:%02d/km" % (seconds // 60, seconds % 60)


# --------------------------------------------------------------------- doctor
def cmd_doctor(args: argparse.Namespace) -> int:
    rows = []
    ok = True

    # CDP + plan
    cdp = None
    try:
        cdp = GarminCDP(cdp_url=args.cdp)
        rows.append(["CDP", "ok", "%s · %s" % (cdp.cdp_url, cdp.tab_url[:70])])
        api = GarminCoachAPI(cdp)
        plans = api.list_plans()
        active = api.active_plan()
        if active:
            rows.append(["Garmin 计划", "ok", "%s (%s)" % (active.get("name"), active.get("trainingPlanId"))])
            detail = api.plan_detail(int(active["trainingPlanId"]))
            tasks = detail.get("taskList") or []
            rows.append(["已物化任务", "ok" if tasks else "warn", "%d 节" % len(tasks)])
            if not tasks:
                ok = False
        else:
            rows.append(["Garmin 计划", "fail", "没有 active plan"])
            ok = False
        rows.append(["计划列表", "ok", "%d 个" % len(plans)])
    except (CDPUnavailable, SessionExpired, CDPError, APIError) as exc:
        rows.append(["CDP / Garmin", "fail", str(exc)[:160]])
        ok = False
    finally:
        if cdp is not None:
            cdp.close()

    # cache
    root = cache_dir(args.cache_dir)
    plan = read_json(root / "plan.json")
    if isinstance(plan, dict):
        age = _plan_age_hours(plan)
        rows.append(["计划缓存", "ok", "%s（%.1f 小时前）" % (root / "plan.json", age or 0)])
    else:
        rows.append(["计划缓存", "warn", "没有 plan.json；运行 gc.py fetch"])
        ok = False

    # DB
    db = Database(args.db)
    if db.available:
        wellness = db.wellness(days=14)
        activities = db.activities(days=7)
        latest = wellness[-1]["calendar_date"] if wellness else "-"
        rows.append(["本地数据库", "ok", "%s" % db.path])
        rows.append(["健康数据", "ok" if wellness else "warn", "最近 %s（%d 天）" % (latest, len(wellness))])
        rows.append(["活动数据", "ok" if activities else "warn", "近 7 天 %d 条" % len(activities)])
    else:
        rows.append(["本地数据库", "warn", "未找到 activities.db；brief 将只输出计划"])
    db.close()

    if args.json:
        _print_json({"ok": ok, "rows": rows})
        return 0 if ok else 1
    print("| 检查项 | 状态 | 详情 |")
    print("|---|---|---|")
    for name, status, detail in rows:
        print("| %s | %s | %s |" % (name, status, detail))
    return 0 if ok else 1


# -------------------------------------------------------------------- history
def cmd_history(args: argparse.Namespace) -> int:
    root = cache_dir(args.cache_dir) / "history"
    files = sorted(root.glob("*.json"))
    if not files:
        print("没有历史快照。")
        return 0
    snapshots = []
    for path in files:
        payload = read_json(path)
        if not isinstance(payload, dict):
            continue
        meta = payload.get("plan") or {}
        goal = meta.get("goal") or {}
        days = payload.get("days") or []
        snapshots.append(
            {
                "date": path.stem,
                "hash": payload.get("content_hash"),
                "plan": meta.get("name"),
                "goal": goal.get("time_label"),
                "days": len(days),
                "range": "%s → %s" % (days[0]["date"], days[-1]["date"]) if days else "-",
            }
        )
    if args.json:
        _print_json(snapshots)
        return 0
    print("| 日期 | 计划 | 目标 | 覆盖 | 天数 | hash |")
    print("|---|---|---|---|---|---|")
    for snap in snapshots:
        print("| %s | %s | %s | %s | %s | %s |" % (snap["date"], snap["plan"], snap["goal"], snap["range"], snap["days"], snap["hash"]))
    if args.diff and len(snapshots) >= 2:
        print("")
        print(_diff_snapshots(read_json(root / ("%s.json" % snapshots[-2]["date"])), read_json(root / ("%s.json" % snapshots[-1]["date"]))))
    return 0


def _diff_snapshots(old: Dict[str, Any], new: Dict[str, Any]) -> str:
    def index(plan: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
        out = {}
        for workout in iter_workouts(plan):
            key = workout.get("uuid") or "%s|%s" % (workout.get("calendar_date"), workout.get("name"))
            out[key] = workout
        return out

    a = index(old)
    b = index(new)
    lines = ["### 计划变化（%s → %s）" % (old.get("fetched_at", "?")[:10], new.get("fetched_at", "?")[:10])]
    added = [k for k in b if k not in a]
    removed = [k for k in a if k not in b]
    changed = []
    for key in sorted(set(a) & set(b)):
        old_w, new_w = a[key], b[key]
        fields = ["name", "target_label", "duration_label", "status", "phrase"]
        delta = {f: (old_w.get(f), new_w.get(f)) for f in fields if old_w.get(f) != new_w.get(f)}
        if delta:
            changed.append((key, delta))
    lines.append("")
    lines.append("- 新增：%d" % len(added))
    for key in added[:20]:
        w = b[key]
        lines.append("  - %s %s %s" % (w.get("calendar_date"), w.get("name"), w.get("target_label") or ""))
    lines.append("- 删除：%d" % len(removed))
    for key in removed[:20]:
        w = a[key]
        lines.append("  - %s %s %s" % (w.get("calendar_date"), w.get("name"), w.get("target_label") or ""))
    lines.append("- 变更：%d" % len(changed))
    for key, delta in changed[:20]:
        w = b[key]
        bits = ", ".join("%s %s→%s" % (f, v[0], v[1]) for f, v in delta.items())
        lines.append("  - %s %s：%s" % (w.get("calendar_date"), w.get("name"), bits))
    return "\n".join(lines)


# ----------------------------------------------------------------------- main
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="gc.py",
        description="Garmin Coach 自适应计划读取与 P1 处方合并（只读）",
    )
    parser.add_argument("--cache-dir", default=None, help="缓存目录（默认 ~/.cache/garmin-coach）")
    parser.add_argument("--cdp", default=None, help="CDP 地址（默认 http://127.0.0.1:9994）")
    parser.add_argument("--db", default=None, help="pbRun SQLite 路径（默认自动探测）")
    parser.add_argument("--debug", action="store_true", help="出错时打印完整 traceback")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("fetch", help="抓取计划与课表详情")
    p.add_argument("--plan-id", type=int, default=None)
    p.add_argument("--days", type=int, default=14, help="抓取未来 N 天的课表详情（默认 14）")
    p.add_argument("--all", action="store_true", help="抓取 taskList 里的全部课")
    p.add_argument("--refresh", action="store_true", help="忽略课表详情缓存")
    p.add_argument("--ttl", type=float, default=6.0, help="课表详情缓存 TTL（小时）")
    p.add_argument("--date", default=None, help="把某天当作 today（测试用）")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_fetch)

    p = sub.add_parser("plan", help="输出计划总览")
    p.add_argument("--date", default=None)
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_plan)

    p = sub.add_parser("today", help="输出某天的 Garmin 安排")
    p.add_argument("--date", default=None)
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_today)

    p = sub.add_parser("week", help="输出本周课表")
    p.add_argument("--date", default=None)
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_week)

    p = sub.add_parser("brief", help="计划 + 恢复 + 实际 + 冲突 + 今日处方")
    p.add_argument("--date", default=None)
    p.add_argument("--json", action="store_true")
    p.add_argument("--stale-hours", type=float, default=6.0)
    p.set_defaults(func=cmd_brief)

    p = sub.add_parser("diff", help="本周计划 vs 实际")
    p.add_argument("--date", default=None)
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_diff)

    p = sub.add_parser("doctor", help="连通性 / 缓存 / 数据库健康检查")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_doctor)

    p = sub.add_parser("history", help="历史快照")
    p.add_argument("--diff", action="store_true", help="对比最近两个快照")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_history)

    p = sub.add_parser("race", help="比赛配速/心率执行计划")
    p.add_argument("--distance", default="half", choices=["half", "hm", "10k", "5k"])
    p.add_argument("--temp", type=float, default=22.0, help="比赛日气温（°C）")
    p.add_argument("--goal", default=None, help="目标时间，如 1:43:00 或 20:00")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_race)

    p = sub.add_parser("goals", help="比赛目标可行性（对照 PB 与历史进步速率）")
    p.add_argument("--date", default=None)
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_goals)

    p = sub.add_parser("equiv", help="Riegel 1.06 等效成绩")
    p.add_argument("--time", required=True, help="已知成绩，如 46:18")
    p.add_argument("--from", dest="from_distance", default="10k", choices=["5k", "10k", "half"])
    p.add_argument("--to", dest="to_distance", default="half", choices=["5k", "10k", "half"])
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_equiv)

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except SystemExit:
        raise
    except (CDPUnavailable, SessionExpired, CDPError, APIError) as exc:
        sys.stderr.write("Garmin 连接失败: %s\n" % exc)
        if args.debug:
            traceback.print_exc()
        return 2
    except Exception as exc:
        sys.stderr.write("错误: %s\n" % exc)
        if args.debug:
            traceback.print_exc()
        return 1
