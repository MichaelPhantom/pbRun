"""Normalize Garmin Coach payloads into a stable, documented schema.

The raw Garmin payload is optimized for the web UI, not for analysis:
  * pace targets are metres/second, with `targetValueOne` = fast bound;
  * repeats are nested `RepeatGroupDTO` objects;
  * rest days are tasks with `restDay: true` and no workout name;
  * adaptive plans only materialise the current and next week.

Everything downstream (render / rules / brief) consumes this normalized shape.
Schema version 1 is intentionally small and additive-only.
"""
from __future__ import annotations

import datetime as _dt
import hashlib
import json
from typing import Any, Dict, Iterable, List, Optional, Tuple

SCHEMA_VERSION = 1

SPORT_LABELS = {
    "running": "跑步",
    "strength_training": "力量",
    "cycling": "骑行",
    "swimming": "游泳",
    "walking": "步行",
    "other": "其他",
}

EFFECT_LABELS = {
    "AEROBIC_BASE": "有氧基础",
    "RECOVERY": "恢复",
    "TEMPO": "节奏",
    "THRESHOLD": "阈值",
    "LACTATE_THRESHOLD": "乳酸阈值",
    "VO2MAX": "最大摄氧",
    "SPEED": "速度",
    "ANAEROBIC": "无氧",
    "INVALID": "无",
}

PHRASE_LABELS = {
    "BASE": "基础有氧",
    "TRAINING_READINESS_BASE": "按恢复状态调整的基础课",
    "EASY_WEEK_LOAD_REST": "减量周休息",
    "FORCED_REST": "强制休息",
    "LONG_WORKOUT": "长距离",
    "ANAEROBIC_SPEED": "无氧速度",
    "LACTATE_THRESHOLD": "乳酸阈值",
    "STRENGTH_PRE_RUN_ACTIVATION_7_1_RUNNING_BODYWEIGHT": "跑前激活（自重）",
    "STRENGTH_TOTAL_BODY_CIRCUIT_12_GENERIC_BODYWEIGHT": "全身循环（自重）",
}

PHASE_LABELS = {
    "BASE": "基础期",
    "BUILD": "进展期",
    "PEAK": "巅峰期",
    "TAPER": "减量期",
    "TARGET_EVENT_DAY": "比赛日",
}

STEP_TYPE_LABELS = {
    "warmup": "热身",
    "interval": "主课",
    "recovery": "恢复",
    "rest": "休息",
    "cooldown": "冷身",
    "repeat": "重复",
    "other": "其他",
}

# Garmin strength exercise enums -> Chinese labels.  Unknown names are shown
# verbatim instead of being guessed; see references/workout-semantics.md.
EXERCISE_LABELS = {
    "ROLL_DOWN": "滚背放松",
    "LUNGES_WITH_KNEE_LIFT": "弓步抬膝",
    "KNEE_FOLDS": "屈膝",
    "HIP_RAISE": "臀桥",
    "SCISSORS": "剪刀腿",
    "CALF_RAISE": "提踵",
    "SINGLE_LEG_DEADLIFT": "单腿硬拉",
    "SQUAT": "深蹲",
    "LUNGE": "弓步",
    "PLANK": "平板支撑",
    "DEAD_BUG": "死虫",
    "GLUTE_BRIDGE": "臀桥",
    "BIRD_DOG": "鸟狗",
    "CLAMSHELL": "蚌式",
    "LATERAL_BAND_WALK": "侧向弹力带走",
    "MONSTER_WALK": "怪兽走",
    "LEG_SWING": "摆腿",
    "HIGH_KNEES": "高抬腿",
    "BUTT_KICKS": "后踢腿",
    "SKIPPING": "跳绳步",
    "JUMPING_JACK": "开合跳",
    "MOUNTAIN_CLIMBER": "登山跑",
    "RUSSIAN_TWIST": "俄罗斯转体",
    "SIT_UP": "仰卧起坐",
    "PUSH_UP": "俯卧撑",
    "TRICEP_DIP": "臂屈伸",
    "SUPERMAN": "超人式",
}

# Garmin renames its own labels over time (2026-12-14: "LACTATE_THRESHOLD" was
# introduced for threshold work, replacing "THRESHOLD").  A missing label is not
# cosmetic: is_quality silently becomes False, which makes the gate 72 h buffer
# and the 10-day quality spacing stop firing.  Keep this set a superset and let
# tests assert every effect seen in fixtures is classified.
QUALITY_EFFECTS = {"TEMPO", "THRESHOLD", "LACTATE_THRESHOLD", "VO2MAX", "SPEED", "ANAEROBIC"}
QUALITY_PHRASES = {"ANAEROBIC_SPEED", "TEMPO", "THRESHOLD", "LACTATE_THRESHOLD", "VO2MAX"}

WEEKDAY_CN = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]


# --------------------------------------------------------------------- basics
def parse_date(value: Any) -> Optional[_dt.date]:
    if not value:
        return None
    text = str(value).strip()
    if "T" in text:
        text = text.split("T", 1)[0]
    try:
        return _dt.date.fromisoformat(text[:10])
    except Exception:
        return None


def mps_to_sec_per_km(mps: float) -> float:
    if not mps or mps <= 0:
        return 0.0
    return 1000.0 / mps


def format_pace(seconds: float) -> str:
    if not seconds or seconds <= 0:
        return "-"
    seconds = int(round(seconds))
    return "%d:%02d" % (seconds // 60, seconds % 60)


def parse_pace_text(text: Optional[str]) -> Optional[float]:
    """Parse Garmin descriptions such as '5:40/km' or '7x0:10@2:55/km'."""
    if not text:
        return None
    import re

    matches = re.findall(r"(\d{1,2}):(\d{2})", text)
    if not matches:
        return None
    # The last MM:SS in the string is the pace target in Garmin's descriptions.
    minutes, seconds = matches[-1]
    return int(minutes) * 60 + int(seconds)


def format_duration(seconds: Optional[float]) -> str:
    if seconds is None:
        return "-"
    seconds = int(round(seconds))
    if seconds < 60:
        return "%ds" % seconds
    hours, rem = divmod(seconds, 3600)
    minutes, secs = divmod(rem, 60)
    if hours:
        return "%d:%02d:%02d" % (hours, minutes, secs)
    return "%d:%02d" % (minutes, secs)


def week_start(day: _dt.date) -> _dt.date:
    return day - _dt.timedelta(days=day.weekday())


def weekday_cn(day: _dt.date) -> str:
    return WEEKDAY_CN[day.weekday()]


# -------------------------------------------------------------------- targets
def normalize_target(step: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    target_type = step.get("targetType") or {}
    key = target_type.get("workoutTargetTypeKey") or "no.target"
    one = step.get("targetValueOne")
    two = step.get("targetValueTwo")
    zone = step.get("zoneNumber")

    if key == "no.target":
        return None

    if key in ("pace.zone", "pace") and one and two:
        fast_mps = max(float(one), float(two))
        slow_mps = min(float(one), float(two))
        fast = mps_to_sec_per_km(fast_mps)
        slow = mps_to_sec_per_km(slow_mps)
        return {
            "type": "pace",
            "fast_mps": round(fast_mps, 3),
            "slow_mps": round(slow_mps, 3),
            "fast_sec_per_km": round(fast, 1),
            "slow_sec_per_km": round(slow, 1),
            "label": "%s–%s/km" % (format_pace(fast), format_pace(slow)),
            "source": "workout",
        }

    if key in ("speed.zone", "speed") and one and two:
        fast_mps = max(float(one), float(two))
        slow_mps = min(float(one), float(two))
        return {
            "type": "speed",
            "fast_kmh": round(fast_mps * 3.6, 2),
            "slow_kmh": round(slow_mps * 3.6, 2),
            "label": "%.1f–%.1f km/h" % (slow_mps * 3.6, fast_mps * 3.6),
        }

    if key in ("heart.rate.zone", "heart.rate"):
        if zone:
            return {"type": "hr_zone", "zone": int(zone), "label": "Z%d" % int(zone)}
        if one and two:
            low, high = sorted([float(one), float(two)])
            return {
                "type": "hr",
                "low_bpm": int(round(low)),
                "high_bpm": int(round(high)),
                "label": "%d–%d bpm" % (int(round(low)), int(round(high))),
            }

    if key in ("cadence.zone", "cadence") and one and two:
        low, high = sorted([float(one), float(two)])
        return {
            "type": "cadence",
            "low_spm": int(round(low)),
            "high_spm": int(round(high)),
            "label": "%d–%d spm" % (int(round(low)), int(round(high))),
        }

    if key in ("power.zone", "power") and one and two:
        low, high = sorted([float(one), float(two)])
        return {
            "type": "power",
            "low_w": int(round(low)),
            "high_w": int(round(high)),
            "label": "%d–%d W" % (int(round(low)), int(round(high))),
        }

    return {
        "type": key,
        "value_one": one,
        "value_two": two,
        "zone": zone,
        "label": key,
    }


# ---------------------------------------------------------------------- steps
def _step_duration(step: Dict[str, Any]) -> Optional[float]:
    end = step.get("endCondition") or {}
    if end.get("conditionTypeKey") == "time" and step.get("endConditionValue") is not None:
        return float(step["endConditionValue"])
    return None


def _step_distance(step: Dict[str, Any]) -> Optional[float]:
    end = step.get("endCondition") or {}
    if end.get("conditionTypeKey") == "distance" and step.get("endConditionValue") is not None:
        return float(step["endConditionValue"])
    return None


def normalize_step(step: Dict[str, Any]) -> Dict[str, Any]:
    kind = "repeat" if step.get("type") == "RepeatGroupDTO" else "step"
    step_type = ((step.get("stepType") or {}).get("stepTypeKey")) or "other"
    end = step.get("endCondition") or {}
    node = {
        "kind": kind,
        "order": step.get("stepOrder"),
        "step_type": step_type,
        "step_type_label": STEP_TYPE_LABELS.get(step_type, step_type),
        "end_condition": end.get("conditionTypeKey"),
        "duration_sec": _step_duration(step),
        "distance_m": _step_distance(step),
        "target": normalize_target(step),
        "description": step.get("description"),
        "exercise": None,
        "iterations": None,
        "steps": [],
    }

    # Strength steps carry exercise enums instead of pace targets.
    if step.get("exerciseName") or step.get("category"):
        node["exercise"] = {
            "category": step.get("category"),
            "name": step.get("exerciseName"),
            "equipment": step.get("equipmentType"),
        }

    if kind == "repeat":
        children = [normalize_step(child) for child in (step.get("workoutSteps") or [])]
        node["iterations"] = int(step.get("numberOfIterations") or 1)
        node["steps"] = children
        child_duration = sum((c.get("duration_sec") or 0) for c in children)
        child_distance = sum((c.get("distance_m") or 0) for c in children)
        node["duration_sec"] = child_duration * node["iterations"] if child_duration else None
        node["distance_m"] = child_distance * node["iterations"] if child_distance else None
        node["target"] = _main_child_target(children)

    return node


def _main_child_target(children: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    for child in children:
        if child.get("step_type") in ("interval", "warmup", "cooldown") and child.get("target"):
            return child["target"]
    for child in children:
        if child.get("target"):
            return child["target"]
    return None


def iter_steps(steps: Iterable[Dict[str, Any]]) -> Iterable[Dict[str, Any]]:
    for step in steps:
        yield step
        for child in step.get("steps") or []:
            yield child


def step_duration(step: Dict[str, Any]) -> float:
    return float(step.get("duration_sec") or 0)


def step_distance_m(step: Dict[str, Any], fallback_pace: Optional[float] = None) -> float:
    if step.get("kind") == "repeat":
        per_round = sum(step_distance_m(child, fallback_pace) for child in step.get("steps") or [])
        return per_round * int(step.get("iterations") or 1)
    if step.get("distance_m"):
        return float(step["distance_m"])
    duration = step_duration(step)
    target = step.get("target") or {}
    pace = target.get("fast_sec_per_km")
    slow = target.get("slow_sec_per_km")
    if pace and slow:
        pace = (pace + slow) / 2.0
    # Rest / recovery steps carry no pace target and must not inherit the
    # workout-level fallback (a 3:00 rest in a sprint workout would otherwise
    # be counted as ~1km of sprinting).  They are standing or walking.
    if not pace and step.get("step_type") in ("rest", "recovery"):
        return 0.0
    if not pace:
        pace = fallback_pace
    if duration and pace:
        return duration / pace * 1000.0
    return 0.0


def _main_target(steps: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Pick the target that characterizes the workout (the main set)."""
    for step in steps:
        if step.get("kind") == "repeat":
            target = step.get("target")
            if target:
                return target
    for step in steps:
        if step.get("step_type") in ("interval", "warmup", "cooldown") and step.get("target"):
            return step["target"]
    for step in iter_steps(steps):
        if step.get("target"):
            return step["target"]
    return None


def _summarize_steps(steps: List[Dict[str, Any]], fallback_pace: Optional[float] = None) -> str:
    parts = []
    for step in steps:
        if step.get("kind") == "repeat":
            children = []
            for child in step.get("steps") or []:
                children.append(_step_label(child))
            parts.append("%d × (%s)" % (int(step.get("iterations") or 1), " + ".join(children)))
        else:
            parts.append(_step_label(step, fallback_pace))
    return " → ".join(parts)


def _step_label(step: Dict[str, Any], fallback_pace: Optional[float] = None) -> str:
    label = step.get("step_type_label") or step.get("step_type") or "步骤"
    duration = step.get("duration_sec")
    distance = step.get("distance_m")
    if distance:
        amount = "%.0fm" % distance
    elif duration:
        amount = format_duration(duration)
    else:
        amount = "手动"
    target = step.get("target") or {}
    if target.get("label"):
        return "%s %s @ %s" % (label, amount, target["label"])
    exercise = step.get("exercise") or {}
    if exercise.get("name"):
        name = EXERCISE_LABELS.get(exercise["name"], exercise["name"])
        return "%s %s（%s）" % (label, amount, name)
    return "%s %s" % (label, amount)


# ------------------------------------------------------------------- workouts
def normalize_workout(raw: Optional[Dict[str, Any]], meta: Dict[str, Any]) -> Dict[str, Any]:
    raw = raw or {}
    sport = (
        (raw.get("sportType") or {}).get("sportTypeKey")
        or (meta.get("sportType") or {}).get("sportTypeKey")
        or "other"
    )
    name = raw.get("workoutName") or meta.get("workoutName") or "未命名"
    description = raw.get("description") or meta.get("workoutDescription")
    duration = raw.get("estimatedDurationInSecs") or meta.get("estimatedDurationInSecs")
    effect = raw.get("trainingEffectLabel") or meta.get("trainingEffectLabel") or "INVALID"
    phrase = raw.get("workoutPhrase") or meta.get("workoutPhrase") or ""
    uuid = raw.get("workoutUuid") or meta.get("workoutUuid") or ""
    priority = raw.get("priorityType") or meta.get("priorityType") or ""
    status = meta.get("adaptiveCoachingWorkoutStatus") or ""

    steps = []
    for segment in raw.get("workoutSegments") or []:
        for step in segment.get("workoutSteps") or []:
            steps.append(normalize_step(step))

    fallback_pace = parse_pace_text(description)
    target = _main_target(steps)
    if target is None and fallback_pace and sport == "running":
        # Workout detail was not fetched (or Garmin returned a summary only).
        # Keep the description pace so rules can still flag grey-zone targets.
        target = {
            "type": "pace",
            "fast_sec_per_km": float(fallback_pace),
            "slow_sec_per_km": float(fallback_pace),
            "label": description or format_pace(fallback_pace),
            "source": "description",
        }
    projected = sum(step_distance_m(step, fallback_pace) for step in steps) / 1000.0
    if projected <= 0 and duration and fallback_pace and sport == "running":
        projected = float(duration) / fallback_pace

    step_duration_total = sum(step_duration(step) for step in steps)

    return {
        "uuid": uuid,
        "name": name,
        "sport": sport,
        "sport_label": SPORT_LABELS.get(sport, sport),
        "description": description,
        "detail_available": bool(raw.get("workoutSegments")),
        "duration_sec": duration,
        "duration_label": format_duration(duration),
        "step_duration_sec": step_duration_total,
        "effect": effect,
        "effect_label": EFFECT_LABELS.get(effect, effect),
        "phrase": phrase,
        "phrase_label": PHRASE_LABELS.get(phrase, phrase),
        "priority": priority,
        "status": status,
        "target": target,
        "target_label": (target or {}).get("label") or (description or ""),
        "projected_distance_km": round(projected, 2),
        "steps": steps,
        "summary": _summarize_steps(steps, fallback_pace),
        "is_quality": effect in QUALITY_EFFECTS or phrase in QUALITY_PHRASES,
        "is_long": phrase == "LONG_WORKOUT",
        "is_strength": sport == "strength_training",
    }


def rest_workout(meta: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "uuid": meta.get("workoutUuid") or "",
        "name": "休息",
        "sport": "rest",
        "sport_label": "休息",
        "description": None,
        "detail_available": False,
        "duration_sec": None,
        "duration_label": "-",
        "step_duration_sec": 0,
        "effect": "INVALID",
        "effect_label": "无",
        "phrase": meta.get("workoutPhrase") or "FORCED_REST",
        "phrase_label": PHRASE_LABELS.get(meta.get("workoutPhrase") or "", "休息"),
        "priority": meta.get("priorityType") or "",
        "status": meta.get("adaptiveCoachingWorkoutStatus") or "",
        "target": None,
        "target_label": "",
        "projected_distance_km": 0.0,
        "steps": [],
        "summary": "休息日",
        "is_quality": False,
        "is_long": False,
        "is_strength": False,
    }


# ----------------------------------------------------------------------- plan
def normalize_plan(
    raw_plan: Dict[str, Any],
    events: List[Dict[str, Any]],
    workout_details: Dict[str, Dict[str, Any]],
    fetched_at: Optional[str] = None,
) -> Dict[str, Any]:
    plan_id = raw_plan.get("trainingPlanId")
    tasks = raw_plan.get("taskList") or []

    goal = _goal_from_events(events, plan_id)
    phases = _phases(raw_plan)
    days = _group_days(tasks, workout_details)

    weeks = _build_weeks(days, phases)
    warnings = []
    if not tasks:
        warnings.append("Garmin 没有返回任何已排课任务（taskList 为空）。")
    if tasks:
        dates = sorted({d["date"] for d in days})
        warnings.append(
            "Garmin 自适应计划只物化当前周与下一周：本次覆盖 %s 至 %s，不要据此推断更远的课表。"
            % (dates[0], dates[-1])
        )

    plan = {
        "schema_version": SCHEMA_VERSION,
        "fetched_at": fetched_at or _dt.datetime.now().isoformat(timespec="seconds"),
        "source": {
            "base": "https://connect.garmin.cn",
            "plan_id": plan_id,
            "category": raw_plan.get("trainingPlanCategory"),
        },
        "plan": {
            "id": plan_id,
            "name": raw_plan.get("name"),
            "category": raw_plan.get("trainingPlanCategory"),
            "sub_type": (raw_plan.get("trainingSubType") or {}).get("subTypeKey"),
            "level": (raw_plan.get("trainingLevel") or {}).get("levelKey"),
            "version": (raw_plan.get("trainingVersion") or {}).get("versionName"),
            "status": (raw_plan.get("trainingStatus") or {}).get("statusKey"),
            "start_date": _date_str(raw_plan.get("startDate")),
            "end_date": _date_str(raw_plan.get("endDate")),
            "duration_weeks": raw_plan.get("durationInWeeks"),
            "avg_weekly_workouts": raw_plan.get("avgWeeklyWorkouts"),
            "goal": goal,
            "phases": phases,
            "current_phase": next((p for p in phases if p.get("current")), None),
            "supplemental_sports": raw_plan.get("supplementalSports") or [],
        },
        "days": days,
        "weeks": weeks,
        "warnings": warnings,
    }
    plan["content_hash"] = _hash_plan(plan)
    return plan


def _goal_from_events(events: List[Dict[str, Any]], plan_id: Any) -> Optional[Dict[str, Any]]:
    for event in events or []:
        customization = event.get("eventCustomization") or {}
        if customization.get("trainingPlanId") not in (None, plan_id):
            continue
        goal = customization.get("customGoal") or {}
        target = event.get("completionTarget") or {}
        seconds = goal.get("value") if goal.get("unit") == "second" else None
        distance = target.get("value") if target.get("unitType") == "distance" else None
        if seconds or distance:
            pace = None
            if seconds and distance:
                pace = float(seconds) / float(distance)
            return {
                "distance_km": distance,
                "time_sec": seconds,
                "time_label": format_duration(seconds) if seconds else None,
                "pace_sec_per_km": round(pace, 1) if pace else None,
                "pace_label": format_pace(pace) if pace else None,
                "event_name": event.get("eventName"),
                "event_date": event.get("date"),
                "event_id": event.get("id"),
            }
    return None


def _phases(raw_plan: Dict[str, Any]) -> List[Dict[str, Any]]:
    source = raw_plan.get("adaptivePlanPhases") or raw_plan.get("planPhases") or []
    phases = []
    for phase in source:
        key = phase.get("trainingPhase") or ""
        phases.append(
            {
                "phase": key,
                "label": PHASE_LABELS.get(key, key),
                "start_date": phase.get("startDate"),
                "end_date": phase.get("endDate"),
                "current": bool(phase.get("currentPhase")),
            }
        )
    return phases


def _group_days(tasks: List[Dict[str, Any]], details: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
    buckets = {}  # type: Dict[str, List[Dict[str, Any]]]
    for task in tasks:
        date_str = task.get("calendarDate")
        if not date_str:
            continue
        meta = task.get("taskWorkout") or {}
        if meta.get("restDay"):
            workout = rest_workout(meta)
        else:
            uuid = meta.get("workoutUuid") or ""
            workout = normalize_workout(details.get(uuid), meta)
        workout["calendar_date"] = date_str
        workout["week_id"] = task.get("weekId")
        workout["day_of_week_id"] = task.get("dayOfWeekId")
        workout["workout_order"] = task.get("workoutOrder")
        workout["grouped"] = bool(task.get("grouped"))
        buckets.setdefault(date_str, []).append(workout)

    days = []
    for date_str in sorted(buckets):
        day = parse_date(date_str)
        workouts = sorted(buckets[date_str], key=lambda w: (w.get("workout_order") or 0, w.get("name") or ""))
        days.append(
            {
                "date": date_str,
                "weekday": weekday_cn(day) if day else "",
                "week_start": week_start(day).isoformat() if day else None,
                "week_id": workouts[0].get("week_id") if workouts else None,
                "workouts": workouts,
                "rest_day": all(w.get("sport") == "rest" for w in workouts),
            }
        )
    return days


def _build_weeks(days: List[Dict[str, Any]], phases: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    buckets = {}  # type: Dict[str, List[Dict[str, Any]]]
    for day in days:
        buckets.setdefault(day["week_start"], []).append(day)

    weeks = []
    for start_str in sorted(buckets):
        week_days = buckets[start_str]
        start = parse_date(start_str)
        end = start + _dt.timedelta(days=6) if start else None
        workouts = [w for d in week_days for w in d["workouts"]]
        running = [w for w in workouts if w.get("sport") == "running"]
        strength = [w for w in workouts if w.get("sport") == "strength_training"]
        phase = _phase_for(start, phases)
        weeks.append(
            {
                "week_id": week_days[0].get("week_id"),
                "week_index": (week_days[0].get("week_id") + 1) if week_days[0].get("week_id") is not None else None,
                "start": start_str,
                "end": end.isoformat() if end else None,
                "phase": phase.get("phase") if phase else None,
                "phase_label": phase.get("label") if phase else None,
                "running_sessions": len(running),
                "strength_sessions": len(strength),
                "quality_sessions": sum(1 for w in running if w.get("is_quality")),
                "long_runs": sum(1 for w in running if w.get("is_long")),
                "rest_days": sum(1 for d in week_days if d.get("rest_day")),
                "running_km": round(sum(float(w.get("projected_distance_km") or 0) for w in running), 2),
                "running_duration_sec": sum(float(w.get("duration_sec") or 0) for w in running),
                "workouts": workouts,
            }
        )
    return weeks


def _phase_for(day: Optional[_dt.date], phases: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if day is None:
        return None
    for phase in phases:
        start = parse_date(phase.get("start_date"))
        end = parse_date(phase.get("end_date"))
        if start and end and start <= day <= end:
            return phase
    return None


def _date_str(value: Any) -> Optional[str]:
    day = parse_date(value)
    return day.isoformat() if day else None


def _hash_plan(plan: Dict[str, Any]) -> str:
    payload = {
        "plan": plan.get("plan"),
        "days": plan.get("days"),
        "weeks": plan.get("weeks"),
    }
    blob = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:16]


# -------------------------------------------------------------------- helpers
def find_day(plan: Dict[str, Any], date_str: str) -> Optional[Dict[str, Any]]:
    for day in plan.get("days") or []:
        if day.get("date") == date_str:
            return day
    return None


def find_week(plan: Dict[str, Any], date_str: str) -> Optional[Dict[str, Any]]:
    day = parse_date(date_str)
    if not day:
        return None
    start = week_start(day).isoformat()
    for week in plan.get("weeks") or []:
        if week.get("start") == start:
            return week
    return None


def iter_workouts(plan: Dict[str, Any]) -> Iterable[Dict[str, Any]]:
    for day in plan.get("days") or []:
        for workout in day.get("workouts") or []:
            yield workout
