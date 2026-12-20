"""Coach guardrails and the plan-vs-P1 conflict engine.

The Garmin Coach plan is an *input*, not the authority.  This module encodes the
athlete's P1 constraints (aerobic rebuild, <=200 km/month, one quality session
per 10 days, 190 spm, chest strap) and turns every disagreement into an explicit,
severity-ranked conflict with a concrete recommendation.

v2 (2026-12-05) is derived from four races and second-by-second analysis:

  2025-11-29  10k  49:42   HR 171/179   negative split, conservative
  2026-03-15  half 1:43:42 HR 172/178   0% >= LTHR, textbook pacing
  2026-10-18  10k  46:18   HR 176/188   peak, 25 C
  2026-11-01  half 1:49:30 HR 177/187   49% >= LTHR, +23 s/km fade

The rule is therefore not "run harder".  It is: keep 80% of volume easy, make
the one quality session count, keep the long run aerobic, and never spend the
threshold budget in the first 10 km of a half marathon.
"""
from __future__ import annotations

import datetime as _dt
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .model import find_day, iter_workouts, parse_date


@dataclass
class Guardrails:
    # ---------------------------------------------------- easy / recovery (P1)
    easy_pace_fast_sec: int = 395          # 6:35/km
    easy_pace_slow_sec: int = 405          # 6:45/km
    easy_hr_cap: int = 133
    recovery_pace_fast_sec: int = 410      # 6:50/km
    recovery_pace_slow_sec: int = 420      # 7:00/km
    recovery_hr_cap: int = 128

    # ---------------------------------------------------------- long run (v2)
    long_run_hr_cap: int = 146
    long_run_pace_floor_sec: int = 350     # never faster than 5:50/km
    long_run_pace_fast_sec: int = 350      # 5:50/km
    long_run_pace_slow_sec: int = 405      # 6:45/km
    long_run_preferred_fast_sec: int = 370 # 6:10/km
    long_run_preferred_slow_sec: int = 390 # 6:30/km
    long_run_min_km: float = 16.0
    long_run_max_km: float = 20.0
    long_run_share_max: float = 0.45       # a 16 km long run in a 36 km week is 44%

    # ------------------------------------------------------- threshold / dose
    threshold_hr_target: int = 178         # the target, not the ceiling
    threshold_hr_cap: int = 182            # fuse for short intervals only
    quality_interval_hr_floor: int = 176
    quality_work_min: int = 16             # 4 x 4 min
    quality_per_week: int = 1
    quality_spacing_days: int = 10
    quality_reduced_work_min: int = 12     # 3 x 4 min on a mild amber morning
    quality_reduced_hr_cap: int = 178
    sleep_quality_floor_hours: float = 6.0
    rhr_quality_ceiling: int = 47

    # -------------------------------------------------------------- volume
    monthly_volume_cap_km: float = 200.0
    weekly_volume_cap_km: float = 46.0     # 200 / 4.33; keeps the month legal
    weekly_volume_amber_km: float = 50.0
    weekly_volume_red_km: float = 55.0

    # ------------------------------------------------------------- strength
    strength_per_week: int = 2
    strength_before_quality_hours: int = 48

    # -------------------------------------------------------------- cadence
    cadence_target: int = 190

    # ------------------------------------------- LTHR / race anchors (v2)
    lthr: float = 178.5                    # observed 178-179, not the 181.65 model
    half_hr_cap: int = 174                 # whole-race average ceiling
    half_first_half_hr_cap: int = 176      # first 10 km ceiling
    half_max_hr: int = 182
    ten_k_first_half_hr_cap: int = 178
    ten_k_max_hr: int = 190
    five_k_first_half_hr_cap: int = 184
    five_k_max_hr: int = 192

    half_pace_cool_fast_sec: int = 295     # 4:55 at <=15 C
    half_pace_cool_slow_sec: int = 300     # 5:00
    half_pace_warm_fast_sec: int = 305     # 5:05 at >=22 C (hard starting floor)
    half_pace_warm_slow_sec: int = 310     # 5:10
    half_first_km_cap_sec: int = 303       # 5:03, cool-weather reference

    ten_k_pace_cool_fast_sec: int = 275    # 4:35
    ten_k_pace_cool_slow_sec: int = 280    # 4:40
    ten_k_first_km_cap_sec: int = 285      # 4:45
    five_k_pace_cool_fast_sec: int = 250   # 4:10
    five_k_pace_cool_slow_sec: int = 258   # 4:18
    five_k_first_km_cap_sec: int = 260     # 4:20

    heat_base_temp_c: float = 15.0
    heat_half_sec_per_c: float = 0.8
    heat_10k_sec_per_c: float = 0.6
    heat_5k_sec_per_c: float = 0.5
    heat_cap_sec: float = 20.0

    # ------------------------------------------------------- gate test (G1)
    # Next clean retest after the 12/20 red gate (mid-run 10.0 km/h window).
    # Change it together with SKILL.md, coaching-guardrails.md and operations.md.
    gate_test_date: str = "2027-01-23"
    gate_test_speed_kmh: float = 10.0
    gate_test_duration_min: int = 30
    gate_test_hr_target: int = 137         # <=137 green
    gate_test_hr_amber: int = 140          # 138-140 amber
    gate_test_temp_c: float = 22.0
    gate_test_hr_per_degree: float = 0.36  # HR22 = HR + 0.36 * (22 - T)
    gate_quality_buffer_hours: int = 72
    gate_strength_buffer_hours: int = 48

    # ----------------------------------------------------- recovery (G0 v2)
    sleep_green_hours: float = 6.5
    sleep_red_hours: float = 5.5
    sleep3_green_hours: float = 6.0
    sleep3_red_hours: float = 5.5
    rhr_green: int = 46
    rhr_red: int = 49
    bb_green: int = 70
    bb_red: int = 60
    hrv_low_days_red: int = 2
    pain_red: int = 2                      # >2/10 is a stop-running red flag

    # ------------------------------------------- sleep architecture (v2.4)
    # Duration says whether there was time to sleep.  Architecture says whether
    # the sleep actually repaired anything.  These never flip the recovery
    # level on their own — see ``sleep_quality`` for why — they only cap the
    # dose and surface a lever.
    sleep_score_green: int = 60            # Garmin sleep score; <60 = fragmented
    sleep_score_poor_streak_days: int = 3  # 3 nights in a row is a pattern
    sleep_efficiency_green: float = 85.0   # asleep / in-bed, percent
    sleep_efficiency_poor: float = 80.0    # clinical insomnia line
    sleep_awake_amber_min: int = 90        # awake minutes in one night
    sleep_rem_green_pct: float = 12.0      # REM share of sleep
    sleep_rem_poor_pct: float = 10.0       # markedly low REM share
    sleep_poor_axes: int = 2               # how many broken axes make a bad night
    #: Late starts wreck this athlete's sleep (corr -0.37, n=23).  Used for the
    #: advice text only; the model never predicts sleep from a start hour.
    late_run_hour: int = 19

    # ------------------------------------------------- P1 periodization overlay
    # Garmin only materializes two weeks and its day type is an input, not the
    # authority.  Dates pinned here override Garmin: "long_run", "quality",
    # "rest".  Keep this in sync with references/training-plan.md.
    p1_sessions: Dict[str, str] = field(default_factory=dict)

    # ------------------------------------------------------ race calendar (P1)
    # Planned races, keyed by ISO date:
    #   {"distance": "half", "goal_sec": 6000, "label": "1:40:00",
    #    "condition": "硬目标 ≤1:40:00（理想 1:35–1:39）"}
    # `goal_sec` is the *execution* target for that date, not the 12-month
    # ambition.  `gc.py goals` and RACE_TARGET_GAP judge it against the current
    # PB, so a wish cannot silently become a race plan.
    #
    # The calendar lives here (not only in ~/.cache/garmin-coach/guardrails.json)
    # because a race date is a promise, and a cache wipe must not erase it.
    # references/training-plan.md section 0 must be changed in the same commit.
    race_calendar: Dict[str, Dict[str, Any]] = field(
        default_factory=lambda: {
            "2027-02-28": {
                "distance": "half",
                "goal_sec": 6000,
                "label": "1:40:00",
                "condition": "硬目标 ≤1:40:00（理想 1:35–1:39）；2027-01-31 10K ≤43:39 为硬目标检查点（≤43:12 → 1:39 卡，≤41:23 → 1:35 卡）；未达仍按 ≤1:40 备战，不降级目标",
            },
            "2027-05-31": {
                "distance": "half",
                "goal_sec": 6120,
                "label": "1:42:00",
                "condition": "Base 2 检查点；2027-03-31 10K ≤45:00 才保留",
            },
            "2027-12-31": {
                "distance": "half",
                "goal_sec": 5700,
                "label": "1:35:00",
                "condition": "12 个月节点；需 2027-10-31 10K ≤43:30",
            },
        }
    )
    race_horizon_days: int = 120           # only judge races inside this window
    race_stretch_ratio: float = 1.5        # x historical progress -> warn
    race_unrealistic_ratio: float = 3.0    # x historical progress -> critical
    gate_race_buffer_days: int = 14        # a gate this close to a race is void

    # ---------------------------------------------------------- goal realism
    goal_tolerance_sec: int = 300
    # 2025-11-29 -> 2026-10-18: 10K -2:58 in 11 months, about 3.7 s/week.
    historical_progress_sec_per_week: float = 3.7
    # 10K 45:20 -> Riegel half 1:40:01, actual half 1:45:42: 3:41 of endurance
    # gap that a 10K time does not buy.  Subtracted before converting a half
    # target into a required 10K.
    half_endurance_gap_sec: int = 221

    # A base run whose midpoint is faster than this is "grey zone" for this
    # athlete.  The true easy band is 6:35-6:45 / HR<=133.
    grey_zone_fast_sec: int = 395

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "Guardrails":
        if not data:
            return cls()
        allowed = {f for f in cls.__dataclass_fields__}  # type: ignore[attr-defined]
        return cls(**{k: v for k, v in data.items() if k in allowed})


SEVERITY_ORDER = {"critical": 0, "warn": 1, "info": 2}


def _conflict(code: str, severity: str, title: str, detail: str, recommendation: str, date: Optional[str] = None) -> Dict[str, Any]:
    return {
        "code": code,
        "severity": severity,
        "date": date,
        "title": title,
        "detail": detail,
        "recommendation": recommendation,
    }


# ------------------------------------------------------------------- recovery
def sleep_quality(wellness: Optional[Dict[str, Any]], guardrails: Guardrails) -> Dict[str, Any]:
    """The second recovery axis: did the sleep actually repair anything?

    Duration and architecture answer different questions, so they are not
    merged into one score:

    * duration ("睡眠 6.8h") says whether there was *time* to recover.  It is
      what the green/amber/red gate already judges.
    * architecture ("6.8h 里醒了 90min、REM 7%") says whether the time *worked*.
      Five nights of that is a repair debt that duration alone cannot see.

    Architecture deliberately does **not** flip the recovery level.  RHR 44,
    BB 90 and HRV 91 with fragmented sleep is not the same body as RHR 48 and
    BB 62 with fragmented sleep, and treating them alike would trade real
    training for a number.  What architecture does instead is cap the *dose*:
    a fragmented week cannot buy a full threshold block or a longer long run,
    because those are the two sessions that spend the repair budget.

    Levels:

    ``good``        score >= 60, efficiency >= 85%, awake < 90 min, REM >= 12%
    ``fragmented``  one or two of those fail, but nothing is badly broken
    ``poor``        three consecutive nights scoring < 50, or a single night
                    that breaks two *structural* axes at once (efficiency
                    under 80% / 90+ min awake / REM under 10%)
    ``unknown``     no sleep payload at all
    """
    metrics = {
        "score": wellness.get("sleep_score") if wellness else None,
        "score_streak": (wellness or {}).get("sleep_score_streak"),
        "score_avg": (wellness or {}).get("sleep_score_avg"),
        "efficiency": (wellness or {}).get("sleep_efficiency"),
        "awake_min": (wellness or {}).get("sleep_awake_min"),
        "rem_pct": (wellness or {}).get("sleep_rem_pct"),
        "deep_pct": (wellness or {}).get("sleep_deep_pct"),
        "debt_hours": (wellness or {}).get("sleep_debt_hours"),
        "window_days": (wellness or {}).get("sleep_window_days"),
        "long_run_cap_km": guardrails.long_run_min_km,
    }
    if not wellness or not wellness.get("available"):
        return {
            "level": "unknown",
            "label": "未知",
            "reasons": ["没有睡眠数据"],
            "metrics": metrics,
            "dose_ceiling": "full",
        }

    score = metrics["score"]
    streak = metrics["score_streak"] or 0
    efficiency = metrics["efficiency"]
    awake = metrics["awake_min"]
    rem_pct = metrics["rem_pct"]

    if score is None and efficiency is None and awake is None and rem_pct is None:
        return {
            "level": "unknown",
            "label": "未知",
            "reasons": ["有日期但没有睡眠结构数据"],
            "metrics": metrics,
            "dose_ceiling": "full",
        }

    reasons = []  # type: List[str]

    # Judge each axis once.  The same axis has a soft line (fragmented) and a
    # hard line (poor), and reporting both would print "REM 7.2% < 10%" next to
    # "REM 7.2% < 12%" in the same sentence.
    score_soft = score is not None and score < guardrails.sleep_score_green
    eff_soft = efficiency is not None and efficiency < guardrails.sleep_efficiency_green
    eff_hard = efficiency is not None and efficiency < guardrails.sleep_efficiency_poor
    awake_soft = awake is not None and awake >= guardrails.sleep_awake_amber_min
    rem_soft = rem_pct is not None and rem_pct < guardrails.sleep_rem_green_pct
    rem_hard = rem_pct is not None and rem_pct < guardrails.sleep_rem_poor_pct

    # Structural breakage is judged on the night itself, not on a streak: one
    # night at 82% efficiency, 90 min awake and 7% REM is a bad night even if
    # it is the first one.  The streak rule catches the slower pattern.
    structural_axes = []  # type: List[str]
    if eff_hard:
        structural_axes.append("睡眠效率 %.0f%% < %.0f%%" % (efficiency, guardrails.sleep_efficiency_poor))
    if awake_soft:
        structural_axes.append("觉醒 %dmin ≥ %d" % (awake, guardrails.sleep_awake_amber_min))
    if rem_hard:
        structural_axes.append("REM %.1f%% < %.0f%%" % (rem_pct, guardrails.sleep_rem_poor_pct))

    streak_poor = streak >= guardrails.sleep_score_poor_streak_days
    if streak_poor:
        reasons.append("连续 %d 晚睡眠分 < %d（今晚 %s）" % (streak, 50, score if score is not None else "-"))
    if len(structural_axes) >= guardrails.sleep_poor_axes:
        reasons.extend(structural_axes)
    poor = bool(reasons)

    fragmented_reasons = []  # type: List[str]
    if score_soft:
        fragmented_reasons.append("睡眠分 %s < %d" % (score, guardrails.sleep_score_green))
    if eff_soft:
        fragmented_reasons.append("睡眠效率 %.0f%% < %.0f%%" % (efficiency, guardrails.sleep_efficiency_green))
    if awake_soft:
        fragmented_reasons.append("觉醒 %dmin ≥ %d" % (awake, guardrails.sleep_awake_amber_min))
    if rem_soft:
        fragmented_reasons.append("REM %.1f%% < %.0f%%" % (rem_pct, guardrails.sleep_rem_green_pct))

    if poor:
        level, label = "poor", "修复不足"
        # One line per axis: a hard-axis line already covers its soft version,
        # and the streak line already names the score.
        extra = []
        if score_soft and not streak_poor:
            extra.append("睡眠分 %s < %d" % (score, guardrails.sleep_score_green))
        if eff_soft and not eff_hard:
            extra.append("睡眠效率 %.0f%% < %.0f%%" % (efficiency, guardrails.sleep_efficiency_green))
        if rem_soft and not rem_hard:
            extra.append("REM %.1f%% < %.0f%%" % (rem_pct, guardrails.sleep_rem_green_pct))
        reasons = reasons + extra
        dose_ceiling = "reduced"
    elif fragmented_reasons:
        level, label = "fragmented", "碎片化"
        reasons = fragmented_reasons
        dose_ceiling = "full"
    else:
        level, label = "good", "良好"
        reasons = ["睡眠分、效率、觉醒、REM 均在绿灯区"]
        dose_ceiling = "full"

    return {
        "level": level,
        "label": label,
        "reasons": reasons,
        "metrics": metrics,
        "dose_ceiling": dose_ceiling,
    }


def recovery_status(wellness: Optional[Dict[str, Any]], guardrails: Guardrails) -> Dict[str, Any]:
    if not wellness or not wellness.get("available"):
        return {
            "level": "unknown",
            "label": "未知",
            "reasons": ["没有本地健康数据（daily_wellness）"],
            "metrics": {},
        }

    reasons = []  # type: List[str]
    red = False
    green = True

    # A row can exist while every metric is still null (watch synced the date
    # before the sleep/HRV payload).  Treat that as unknown, never as green.
    if not any(
        wellness.get(key) is not None
        for key in ("rhr", "sleep_hours", "sleep_3d_avg", "bb_wake", "hrv_status", "pain", "pain_score")
    ):
        return {
            "level": "unknown",
            "label": "未知",
            "reasons": ["健康数据只有日期，RHR/睡眠/HRV/BB 都为空"],
            "metrics": {},
        }

    rhr = wellness.get("rhr")
    if rhr is not None:
        if rhr >= guardrails.rhr_red:
            red = True
            reasons.append("晨起 RHR %s ≥ %s" % (rhr, guardrails.rhr_red))
        elif rhr > guardrails.rhr_green:
            green = False
            reasons.append("晨起 RHR %s 高于绿灯线 %s" % (rhr, guardrails.rhr_green))

    sleep = wellness.get("sleep_hours")
    if sleep is not None:
        if sleep < guardrails.sleep_red_hours:
            red = True
            reasons.append("昨晚睡眠 %.1fh < %.1fh" % (sleep, guardrails.sleep_red_hours))
        elif sleep < guardrails.sleep_green_hours:
            green = False
            reasons.append("昨晚睡眠 %.1fh 未达 %.1fh" % (sleep, guardrails.sleep_green_hours))

    sleep3 = wellness.get("sleep_3d_avg")
    if sleep3 is not None:
        if sleep3 < guardrails.sleep3_red_hours:
            red = True
            reasons.append("近 3 晚平均睡眠 %.1fh < %.1fh" % (sleep3, guardrails.sleep3_red_hours))
        elif sleep3 < guardrails.sleep3_green_hours:
            green = False
            reasons.append("近 3 晚平均睡眠 %.1fh 未达 %.1fh" % (sleep3, guardrails.sleep3_green_hours))

    bb = wellness.get("bb_wake")
    if bb is not None:
        if bb < guardrails.bb_red:
            red = True
            reasons.append("起床 Body Battery %s < %s" % (bb, guardrails.bb_red))
        elif bb < guardrails.bb_green:
            green = False
            reasons.append("起床 Body Battery %s 未达 %s" % (bb, guardrails.bb_green))

    hrv_status = (wellness.get("hrv_status") or "").upper()
    if hrv_status == "LOW":
        rows = wellness.get("rows") or []
        low_streak = 0
        for row in reversed(rows):
            if (row.get("hrv_status") or "").upper() == "LOW":
                low_streak += 1
            else:
                break
        if low_streak >= guardrails.hrv_low_days_red:
            red = True
            reasons.append("HRV 连续 %d 天 LOW（红线 %d 天）" % (low_streak, guardrails.hrv_low_days_red))
        else:
            green = False
            reasons.append("HRV 状态 LOW（连续 %d 天）" % max(low_streak, 1))
    elif hrv_status in ("UNBALANCED", "HIGH"):
        green = False
        reasons.append("HRV 状态 %s" % hrv_status)

    pain = wellness.get("pain")
    if pain is None:
        pain = wellness.get("pain_score")
    if pain is not None:
        try:
            pain = float(pain)
        except (TypeError, ValueError):
            pain = None
        if pain is not None:
            if pain > guardrails.pain_red:
                red = True
                reasons.append("疼痛 %.0f/10 > %d/10" % (pain, guardrails.pain_red))
            elif pain >= 1:
                green = False
                reasons.append("疼痛 %.0f/10（黄灯：跑量 -30%%，不做质量课）" % pain)

    if red:
        level = "red"
    elif green:
        level = "green"
    else:
        level = "amber"

    label = {"green": "绿灯", "amber": "黄灯", "red": "红灯"}.get(level, level)
    # The second axis.  Kept separate from `level` on purpose: a green
    # autonomic morning with a fragmented week is still green, but it must not
    # buy a full threshold block.  See sleep_quality() for the reasoning.
    quality = sleep_quality(wellness, guardrails)
    return {
        "level": level,
        "label": label,
        "reasons": reasons or ["RHR、睡眠、HRV、Body Battery 均在绿灯区"],
        "sleep_quality": quality,
        "metrics": {
            "rhr": rhr,
            "sleep_hours": sleep,
            "sleep_3d_avg": sleep3,
            "bb_wake": bb,
            "hrv_status": hrv_status,
            "pain": pain,
            "sleep_efficiency": quality["metrics"].get("efficiency"),
            "sleep_awake_min": quality["metrics"].get("awake_min"),
            "sleep_rem_pct": quality["metrics"].get("rem_pct"),
            "sleep_score": quality["metrics"].get("score"),
            "sleep_score_streak": quality["metrics"].get("score_streak"),
            "sleep_debt_hours": quality["metrics"].get("debt_hours"),
        },
    }


# ------------------------------------------------------------------ quality dose
def quality_dose(
    recovery: Dict[str, Any],
    guardrails: Guardrails,
    sleep_hours: Optional[float] = None,
    rhr: Optional[int] = None,
) -> Dict[str, Any]:
    """Decide the *dose* of a quality session, not merely yes/no.

    v2: a green morning gets the full 4 x 4 min block.  A mild amber morning
    (sleep >= 6 h and RHR <= 47) gets the minimum effective dose, 3 x 4 min at
    176-178.  Anything worse is a recovery day.  This avoids both extremes:
    never training intensity while waiting for a perfect morning, and never
    spending the threshold budget on a compromised day.

    v2.4: architecture is a *ceiling*, never a promotion.  A green morning with
    three fragmented nights behind it still reads green — RHR, BB and HRV say
    the autonomic system is fine — but it may not buy the full block, because
    the full block is exactly the session that spends the repair budget that
    the fragmented sleep failed to refill.  Duration shortfalls keep their
    existing hard behaviour; architecture only ever reduces.
    """
    level = recovery.get("level")
    if level == "red":
        return {"mode": "skip", "work_min": 0, "hr_floor": 0, "hr_cap": 0, "structure": "", "reason": "恢复红灯"}
    if level == "unknown":
        return {"mode": "skip", "work_min": 0, "hr_floor": 0, "hr_cap": 0, "structure": "", "reason": "没有恢复数据"}

    short_sleep = sleep_hours is not None and sleep_hours < guardrails.sleep_quality_floor_hours
    high_rhr = rhr is not None and rhr > guardrails.rhr_quality_ceiling
    if level == "amber":
        if short_sleep or high_rhr:
            reason = (
                "昨晚睡眠 %.1fh < %.1fh" % (sleep_hours, guardrails.sleep_quality_floor_hours)
                if short_sleep
                else "晨起 RHR %s > %s" % (rhr, guardrails.rhr_quality_ceiling)
            )
            return {"mode": "skip", "work_min": 0, "hr_floor": 0, "hr_cap": 0, "structure": "", "reason": reason}
        return {
            "mode": "reduced",
            "work_min": guardrails.quality_reduced_work_min,
            "hr_floor": guardrails.quality_interval_hr_floor,
            "hr_cap": guardrails.quality_reduced_hr_cap,
            "structure": "3×4min（工作段 HR %d–%d，组间 2min 慢跑）"
            % (guardrails.quality_interval_hr_floor, guardrails.quality_reduced_hr_cap),
            "reason": "恢复黄灯：最低剂量 3×4min，HR≤%d" % guardrails.quality_reduced_hr_cap,
        }

    architecture = recovery.get("sleep_quality") or {}
    if architecture.get("dose_ceiling") == "reduced":
        return {
            "mode": "reduced",
            "work_min": guardrails.quality_reduced_work_min,
            "hr_floor": guardrails.quality_interval_hr_floor,
            "hr_cap": guardrails.quality_reduced_hr_cap,
            "structure": "3×4min（工作段 HR %d–%d，组间 2min 慢跑）"
            % (guardrails.quality_interval_hr_floor, guardrails.quality_reduced_hr_cap),
            "reason": "恢复绿灯但睡眠%s：封顶最低剂量 3×4min，HR≤%d"
            % (architecture.get("label") or "修复不足", guardrails.quality_reduced_hr_cap),
        }

    return {
        "mode": "full",
        "work_min": guardrails.quality_work_min,
        "hr_floor": guardrails.quality_interval_hr_floor,
        "hr_cap": guardrails.threshold_hr_cap,
        "structure": "4×4min（工作段 HR %d–%d，组间 2min 慢跑）"
        % (guardrails.quality_interval_hr_floor, guardrails.threshold_hr_target),
        "reason": "恢复绿灯：4×4min，目标 %d，封顶 %d"
        % (guardrails.threshold_hr_target, guardrails.threshold_hr_cap),
    }


# ------------------------------------------------------------------ conflicts
def _race_calendar_conflicts(
    guardrails: Guardrails,
    current_half_pb: Optional[Dict[str, Any]],
    today: _dt.date,
    current_10k_pb: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """Judge every race inside the planning horizon, plus gate/race clashes.

    Kept here rather than in ``race.py`` so the conflict engine stays free of
    circular imports: ``race.py`` imports ``Guardrails`` from this module.

    The gap is measured on the 10K scale, so the ability basis must be a 10K
    equivalent too.  Passing the half PB would subtract the endurance gap twice
    and turn a 3.8x verdict into 5.3x.  ``current_10k_pb`` wins when given; the
    half PB is only a fallback so the function still works with one input.
    """
    from .race import assess_race_goal  # local import

    conflicts = []  # type: List[Dict[str, Any]]
    if not guardrails.race_calendar:
        return conflicts

    distance_label = {"half": "半马", "10k": "10K", "5k": "5K"}
    basis_pb = current_10k_pb or current_half_pb

    gate_date = parse_date(guardrails.gate_test_date)
    for date_str, entry in sorted(guardrails.race_calendar.items()):
        race_date = parse_date(date_str)
        if not race_date:
            continue
        days = (race_date - today).days
        if days < 0 or days > guardrails.race_horizon_days:
            continue

        distance = entry.get("distance") or "half"
        goal_sec = entry.get("goal_sec")
        label = entry.get("label") or (
            "%d:%02d:%02d" % (int(goal_sec) // 3600, (int(goal_sec) % 3600) // 60, int(goal_sec) % 60)
            if goal_sec
            else "-"
        )

        # A gate measurement one or two weeks before a race cannot be executed:
        # the gate needs a rested morning, the race needs a taper.  Flag it
        # instead of silently keeping an impossible calendar.
        if gate_date and 0 <= (race_date - gate_date).days <= guardrails.gate_race_buffer_days:
            conflicts.append(
                _conflict(
                    "GATE_RACE_CLASH",
                    "warn",
                    "闸门与比赛日期冲突",
                    "%s 的 %s 距 %s 闸门只有 %d 天；闸门要求全休前置，比赛要求减量。"
                    % (date_str, label, guardrails.gate_test_date, (race_date - gate_date).days),
                    "把闸门提前到比赛前 %d 天以上，或赛后顺延；两者不能排在同一周。"
                    % (guardrails.gate_race_buffer_days + 1),
                    date_str,
                )
            )

        if not goal_sec or not basis_pb or not basis_pb.get("duration_sec"):
            continue
        try:
            verdict = assess_race_goal(
                goal_sec, distance, race_date, today, basis_pb, guardrails
            )
        except ValueError:
            continue

        if verdict["verdict"] == "achievable":
            continue
        severity = "critical" if verdict["verdict"] == "unrealistic" else "warn"
        conflicts.append(
            _conflict(
                "RACE_TARGET_GAP",
                severity,
                "比赛目标高于当前能力与历史进步速度",
                "%s %s 目标 %s（%s/km），当前 PB %s，按 10K 等效差 %s；"
                "剩 %.1f 周，需要 %.1f 秒/周，历史 %.1f 秒/周（%.2fx）。"
                % (
                    date_str,
                    distance_label.get(verdict["distance"], verdict["distance"]),
                    verdict["goal_label"],
                    _pace(verdict["goal_pace_sec"]),
                    verdict["current_pb"].get("time_label") if verdict.get("current_pb") else "-",
                    _format_gap(-int(verdict["gap_sec"])),
                    verdict["weeks"],
                    verdict["required_s_per_week"],
                    verdict["historical_s_per_week"],
                    verdict["ratio"],
                ),
                entry.get("condition")
                or "设一个中间检查点（10K 计时）；检查点不过就按可达目标跑，不把愿望当执行目标。",
                date_str,
            )
        )
        if verdict.get("required_10k_label"):
            conflicts.append(
                _conflict(
                    "RACE_TARGET_GAP",
                    "info",
                    "目标所需的 10K 等效",
                    "%s %s 需要 10K %s%s。"
                    % (
                        date_str,
                        label,
                        verdict["required_10k_label"],
                        "（已含 %.0f 秒半马耐力缺口）" % verdict["endurance_gap_sec"]
                        if verdict.get("endurance_gap_sec")
                        else "",
                    ),
                    "用 10K 计时验证，不用目标配速跑训练课。",
                    date_str,
                )
            )
    return conflicts


def detect_conflicts(
    plan: Dict[str, Any],
    wellness: Optional[Dict[str, Any]],
    guardrails: Guardrails,
    current_half_pb: Optional[Dict[str, Any]] = None,
    today: Optional[_dt.date] = None,
    recent_longest_km: Optional[float] = None,
    actual_weekly_km: Optional[Dict[str, float]] = None,
    current_10k_pb: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    today = today or _dt.date.today()
    conflicts = []  # type: List[Dict[str, Any]]

    goal = (plan.get("plan") or {}).get("goal") or {}
    goal_sec = goal.get("time_sec")
    if goal_sec and current_half_pb and current_half_pb.get("duration_sec"):
        pb_sec = int(current_half_pb["duration_sec"])
        gap = pb_sec - int(goal_sec)
        if gap > guardrails.goal_tolerance_sec:
            conflicts.append(
                _conflict(
                    "GOAL_MISMATCH",
                    "critical",
                    "Garmin 计划目标远高于当前能力",
                    "计划目标 %s，当前半马 PB %s（%s），差 %s。"
                    % (goal.get("time_label"), current_half_pb.get("time_label"), current_half_pb.get("date"), _format_gap(gap)),
                    "不要把 1:29 当作 13 周内的执行目标；按 P1 的 12 个月路线图：先跑干净 1:42，再谈 1:35。Garmin 目标只作训练参照。",
                )
            )
        elif gap > 0:
            conflicts.append(
                _conflict(
                    "GOAL_MISMATCH",
                    "warn",
                    "Garmin 计划目标略高于当前 PB",
                    "计划目标 %s，当前半马 PB %s，差 %s。"
                    % (goal.get("time_label"), current_half_pb.get("time_label"), _format_gap(gap)),
                    "可以保留为目标，但不要按目标配速跑所有基础课。",
                )
            )

    # Planned races from the P1 calendar.  A race target is judged on measured
    # ability and measured progress, never on ambition: the same arithmetic that
    # rejected "half 1:35 in 77 days" has to run every time a date is added.
    conflicts.extend(
        _race_calendar_conflicts(guardrails, current_half_pb, today, current_10k_pb)
    )

    # Per-workout pace / distance checks
    for workout in iter_workouts(plan):
        if workout.get("sport") != "running":
            continue
        target = workout.get("target") or {}
        phrase = workout.get("phrase")
        date = workout.get("calendar_date")

        # A long-run warning is only meaningful if the day still contains a long
        # run.  On 12/15 Garmin still carried a 1:42 long run on 12/19 -- the
        # gate day -- and the engine advised "长距离按 5:50–6:45/km 执行" for a
        # session that will never be run.  Pace advice for a cancelled session is
        # not a warning, it is a trap.  Base-pace warnings are different: P1
        # still runs on an easy day, so "don't chase Garmin's 5:19" stays useful.
        # A P1-owned day replaces Garmin's session as written, including a
        # P1 long_run day whose P1 prescription sets the distance and HR cap.
        long_run_cancelled = (
            phrase == "LONG_WORKOUT" and _p1_replaces(workout, guardrails)
        )

        if phrase == "LONG_WORKOUT" and not long_run_cancelled:
            projected = float(workout.get("projected_distance_km") or 0)
            if projected > 0 and not (guardrails.long_run_min_km <= projected <= guardrails.long_run_max_km):
                conflicts.append(
                    _conflict(
                        "LONG_RUN_DISTANCE",
                        "warn",
                        "Garmin 长距离不在 P1 16–20km 区间",
                        "%s 长距离约 %.1fkm；P1 v2 长距离 16–20km。"
                        % (date, projected),
                        "按 16–20km 执行：HR≤%d、配速 %s–%s/km（首选 %s–%s）。超过 20km 需单独评估。"
                        % (
                            guardrails.long_run_hr_cap,
                            _pace(guardrails.long_run_pace_fast_sec),
                            _pace(guardrails.long_run_pace_slow_sec),
                            _pace(guardrails.long_run_preferred_fast_sec),
                            _pace(guardrails.long_run_preferred_slow_sec),
                        ),
                        date,
                    )
                )

        if target.get("type") != "pace":
            continue
        fast = target.get("fast_sec_per_km")
        slow = target.get("slow_sec_per_km")
        if not fast or not slow:
            continue
        midpoint = (fast + slow) / 2.0

        if phrase == "LONG_WORKOUT" and not long_run_cancelled and fast < guardrails.long_run_pace_floor_sec:
            conflicts.append(
                _conflict(
                    "LONG_RUN_TOO_FAST",
                    "critical",
                    "长距离目标配速快于 P1 下限",
                    "%s 长距离目标 %s；P1 要求任何 1km 不得快于 %s/km，且 HR≤%d。"
                    % (date, target.get("label"), _pace(guardrails.long_run_pace_floor_sec), guardrails.long_run_hr_cap),
                    "长距离按 %s–%s/km、HR≤%d 执行，Garmin 配速只作上限提醒。"
                    % (_pace(guardrails.long_run_pace_fast_sec), _pace(guardrails.long_run_pace_slow_sec), guardrails.long_run_hr_cap),
                    date,
                )
            )
        elif phrase in ("BASE", "TRAINING_READINESS_BASE") and midpoint < guardrails.easy_pace_fast_sec:
            conflicts.append(
                _conflict(
                    "BASE_PACE_TOO_FAST",
                    "critical",
                    "Garmin 基础课配速落在灰区",
                    "%s「%s」目标 %s（中点 %s/km）；P1 轻松区是 %s–%s/km、HR≤%d。"
                    % (
                        date,
                        workout.get("name"),
                        target.get("label"),
                        _pace(midpoint),
                        _pace(guardrails.easy_pace_fast_sec),
                        _pace(guardrails.easy_pace_slow_sec),
                        guardrails.easy_hr_cap,
                    ),
                    "按 HR≤%d 跑，配速自然落到 %s–%s/km；不要追 Garmin 的 %s。"
                    % (
                        guardrails.easy_hr_cap,
                        _pace(guardrails.easy_pace_fast_sec),
                        _pace(guardrails.easy_pace_slow_sec),
                        target.get("label"),
                    ),
                    date,
                )
            )

    # Quality spacing: one stimulus per 10 days, not one per calendar week.
    quality_dates = []  # type: List[Any]
    for workout in iter_workouts(plan):
        if workout.get("sport") == "running" and workout.get("is_quality"):
            q_date = parse_date(workout.get("calendar_date"))
            if not q_date:
                continue
            if q_date < today and _is_skipped(workout):
                continue
            quality_dates.append((q_date, workout))
    quality_dates.sort(key=lambda item: item[0])
    for (prev_date, prev_w), (cur_date, cur_w) in zip(quality_dates, quality_dates[1:]):
        gap = (cur_date - prev_date).days
        if gap < guardrails.quality_spacing_days:
            conflicts.append(
                _conflict(
                    "QUALITY_DENSITY",
                    "warn",
                    "两次质量课间隔小于 P1 下限",
                    "%s「%s」与 %s「%s」仅隔 %d 天（P1 要求 ≥%d 天）。"
                    % (prev_w.get("calendar_date"), prev_w.get("name"), cur_w.get("calendar_date"), cur_w.get("name"), gap, guardrails.quality_spacing_days),
                    "保留更接近比赛或状态更好的一次，另一次改为 HR≤%d 的轻松跑。"
                    % guardrails.easy_hr_cap,
                    cur_w.get("calendar_date"),
                )
            )

    # Week-level checks
    for week in plan.get("weeks") or []:
        quality = int(week.get("quality_sessions") or 0)
        grey = _grey_zone_count(week, guardrails)
        if quality + grey > guardrails.quality_per_week + 2:
            conflicts.append(
                _conflict(
                    "GREY_ZONE_VOLUME",
                    "warn",
                    "本周中高强度刺激偏多",
                    "%s–%s 有 %d 次质量课 + %d 次灰区基础课（目标中点快于 %s/km）。"
                    % (week.get("start"), week.get("end"), quality, grey, _pace(guardrails.grey_zone_fast_sec)),
                    "基础课全部压到 HR≤%d；灰区课不等于轻松课。" % guardrails.easy_hr_cap,
                    week.get("start"),
                )
            )
        # Volume gates must be judged on the week that will actually happen, not
        # on Garmin's projected week.  Garmin only materializes two weeks and
        # routinely projects 13-27 km while the athlete has already run 50 km;
        # using `running_km` as the denominator produced a fake LONG_RUN_SHARE
        # warning ("16.9 km = 126% of 13.4 km") on a week that was actually
        # 50.6 km and therefore legal.  Take the larger of plan and actual, but
        # only for the week that contains `today` -- the actual 7-day figure
        # says nothing about a past or future week.
        projected = float(week.get("running_km") or 0)
        week_start = parse_date(week.get("start"))
        week_end = parse_date(week.get("end"))
        actual_km = 0.0
        if actual_weekly_km and week.get("start"):
            actual_km = float(actual_weekly_km.get(str(week.get("start"))) or 0.0)

        # Garmin's projection counts sessions P1 will not run, and omits days P1
        # added.  Replace it with the P1 week when any day is P1-owned.
        p1_week_km = _p1_week_km(week, guardrails)
        planned_km = p1_week_km if p1_week_km is not None else projected
        # Only a week that has already started can be judged on actuals; a
        # future week keeps the planned figure.
        started = bool(week_start and week_start <= today)
        effective_km = max(planned_km, actual_km if started else 0.0)
        if effective_km > guardrails.weekly_volume_cap_km:
            conflicts.append(
                _conflict(
                    "WEEKLY_VOLUME",
                    "warn",
                    "本周跑量超过 P1 计划上限",
                    "%s–%s 跑量约 %.1fkm（P1 计划周量 44–46km；硬上限 50km，月上限 200km）。"
                    % (week.get("start"), week.get("end"), effective_km),
                    "按 P1 周量 44–46km 执行；超出部分改为轻松跑或直接删掉。",
                    week.get("start"),
                )
            )
        if effective_km * 4.33 > guardrails.monthly_volume_cap_km:
            conflicts.append(
                _conflict(
                    "MONTHLY_VOLUME",
                    "warn",
                    "按本周推算月跑量超过 200km",
                    "%s–%s 跑量约 %.1fkm，按 4.33 周/月推算约 %.0fkm。"
                    % (week.get("start"), week.get("end"), effective_km, effective_km * 4.33),
                    "月跑量硬上限 200km；优先删基础课，不删长距离。",
                    week.get("start"),
                )
            )

        # Long run as a share of the week.  v2 keeps the 16 km floor, but warns
        # when the rest of the week is so thin that the long run dominates.
        # A week with no long run at all (e.g. the gate week, where the gate
        # replaces the long run) must not be judged against a long run it will
        # not contain -- that produced "P1 长距离 16.9km = 48%" on a week whose
        # only session on 12/19 is a 30-minute gate test.
        has_long_run = any(
            w.get("is_long")
            for w in week.get("workouts") or []
            if w.get("sport") == "running" and not _p1_replaces(w, guardrails)
        )
        # P1 can add a long run Garmin did not schedule.  Only this week's
        # pinned days count.
        if week_start and week_end:
            for offset in range((week_end - week_start).days + 1):
                if (guardrails.p1_sessions or {}).get(
                    (week_start + _dt.timedelta(days=offset)).isoformat()
                ) == "long_run":
                    has_long_run = True
                    break
        if recent_longest_km and effective_km > 0 and has_long_run:
            p1_long = _p1_long_run_km(recent_longest_km, guardrails)
            share_cap = round(effective_km * guardrails.long_run_share_max, 1)
            if p1_long > share_cap:
                conflicts.append(
                    _conflict(
                        "LONG_RUN_SHARE",
                        "warn",
                        "长距离占周跑量比例过高",
                        "%s–%s 周量约 %.1fkm，P1 长距离 %.1fkm = %.0f%%（上限 %.0f%%）。"
                        % (
                            week.get("start"),
                            week.get("end"),
                            effective_km,
                            p1_long,
                            p1_long / effective_km * 100.0,
                            guardrails.long_run_share_max * 100.0,
                        ),
                        "本周长距离保持 %.1fkm 下限，不要再加其他跑量；或把周量补到 %.0fkm 再上 %.1fkm。"
                        % (
                            guardrails.long_run_min_km,
                            p1_long / guardrails.long_run_share_max,
                            p1_long,
                        ),
                        week.get("start"),
                    )
                )

        # Strength before quality (48h)
        full_strength = [
            w for w in week.get("workouts") or []
            if w.get("sport") == "strength_training" and not _is_activation(w)
        ]
        quality_workouts = [
            w for w in week.get("workouts") or []
            if w.get("sport") == "running"
            and w.get("is_quality")
            and not _p1_replaces(w, guardrails)
        ]
        for strength in full_strength:
            s_date = parse_date(strength.get("calendar_date"))
            if not s_date:
                continue
            for quality_w in quality_workouts:
                q_date = parse_date(quality_w.get("calendar_date"))
                if not q_date:
                    continue
                delta_hours = (q_date - s_date).total_seconds() / 3600.0
                if 0 <= delta_hours < guardrails.strength_before_quality_hours:
                    conflicts.append(
                        _conflict(
                            "STRENGTH_SPACING",
                            "warn",
                            "力量课离质量课太近",
                            "%s 力量「%s」距 %s 质量课仅 %.0f 小时（P1 要求 ≥%d 小时）。"
                            % (
                                strength.get("calendar_date"),
                                strength.get("name"),
                                quality_w.get("calendar_date"),
                                delta_hours,
                                guardrails.strength_before_quality_hours,
                            ),
                            "把力量课移到质量课后 24h 或另一天；质量课前 48h 只做激活/ mobility。",
                            strength.get("calendar_date"),
                        )
                    )

        if len(full_strength) < guardrails.strength_per_week:
            conflicts.append(
                _conflict(
                    "STRENGTH_MISSING",
                    "warn",
                    "本周完整力量课不足",
                    "%s–%s 只有 %d 次完整力量课（P1 要求 %d 次/周；跑前激活不计入）。"
                    % (week.get("start"), week.get("end"), len(full_strength), guardrails.strength_per_week),
                    "补 2 次 30–40min 力量：提踵 3×20–30/单边、单腿硬拉 3×20/单边、弓步抬膝 3×20/单边。",
                    week.get("start"),
                )
            )

    # Gate test conflicts: 72 h from quality, 48 h from full strength.
    gate_date = parse_date(guardrails.gate_test_date)
    if gate_date:
        for workout in iter_workouts(plan):
            w_date = parse_date(workout.get("calendar_date"))
            if not w_date:
                continue
            delta_hours = (w_date - gate_date).total_seconds() / 3600.0
            if delta_hours == -24 and workout.get("sport") == "running":
                conflicts.append(
                    _conflict(
                        "GATE_EVE",
                        "warn",
                        "闸门前一天排了跑步课",
                        "%s「%s」距 %s 闸门复测前 24 小时。" % (workout.get("calendar_date"), workout.get("name"), guardrails.gate_test_date),
                        "按 P1 改为完全休息；闸门测量优先于这节基础课。",
                        workout.get("calendar_date"),
                    )
                )
            if workout.get("sport") == "running" and workout.get("is_quality"):
                if abs(delta_hours) <= guardrails.gate_quality_buffer_hours:
                    conflicts.append(
                        _conflict(
                            "GATE_CONFLICT",
                            "critical",
                            "闸门复测前后 72h 有质量课",
                            "%s「%s」距 %s 闸门复测 %+.0f 小时。"
                            % (workout.get("calendar_date"), workout.get("name"), guardrails.gate_test_date, delta_hours),
                            "闸门复测前 72h 不做质量课；把这次强度课移到复测后 72h 之外。",
                            workout.get("calendar_date"),
                        )
                    )
            elif workout.get("sport") == "strength_training" and not _is_activation(workout):
                if abs(delta_hours) <= guardrails.gate_strength_buffer_hours:
                    conflicts.append(
                        _conflict(
                            "GATE_CONFLICT",
                            "critical",
                            "闸门复测前后 48h 有完整力量课",
                            "%s「%s」距 %s 闸门复测 %+.0f 小时。"
                            % (workout.get("calendar_date"), workout.get("name"), guardrails.gate_test_date, delta_hours),
                            "闸门复测前 48h 只做轻松跑/休息；把完整力量移到复测后 48h 之外。",
                            workout.get("calendar_date"),
                        )
                    )

        # Gate readiness: a measurement is only valid if the days before it are
        # clean.  This is a warning, not an automatic postponement.
        days_to_gate = (gate_date - today).days
        if 0 <= days_to_gate <= 7:
            gate_recovery = recovery_status(wellness, guardrails)
            if gate_recovery["level"] != "green":
                conflicts.append(
                    _conflict(
                        "GATE_READINESS",
                        "warn",
                        "闸门临近但恢复未到绿灯",
                        "距 %s 闸门还有 %d 天，今天恢复%s：%s。"
                        % (guardrails.gate_test_date, days_to_gate, gate_recovery["label"], "；".join(gate_recovery["reasons"])),
                        "闸门是可顺延的测量，不为赶日期牺牲前置条件；至少保证测前 72h 无质量课、48h 无完整力量、前一天全休。",
                        today.isoformat(),
                    )
                )
            # The gate reads a fixed treadmill pace against heart rate, so a
            # fragmented night does not just feel bad — it inflates the number
            # and makes the next four weeks' dosing wrong.  A green morning is
            # necessary but not sufficient.
            gate_quality = gate_recovery.get("sleep_quality") or {}
            if gate_quality.get("level") == "poor":
                conflicts.append(
                    _conflict(
                        "GATE_SLEEP_CONFOUND",
                        "warn",
                        "闸门读数会被睡眠污染",
                        "距 %s 闸门还有 %d 天；睡眠%s：%s。固定配速下，睡眠不足会直接抬高心率读数。"
                        % (
                            guardrails.gate_test_date,
                            days_to_gate,
                            gate_quality.get("label"),
                            "；".join(gate_quality.get("reasons") or []),
                        ),
                        "闸门前 2 晚按 %.1fh 目标补觉；测日晨起睡眠分仍 <50 就把闸门顺延一天，"
                        "不要用被污染的读数重排后面四周的剂量。"
                        % guardrails.sleep_green_hours,
                        today.isoformat(),
                    )
                )

    # Recovery gate
    recovery = recovery_status(wellness, guardrails)
    if recovery["level"] == "red":
        conflicts.append(
            _conflict(
                "RECOVERY_RED",
                "critical",
                "恢复红灯",
                "；".join(recovery["reasons"]),
                "今天不跑强度，改为休息或 20–30min 步行；闸门/质量课顺延。",
                today.isoformat(),
            )
        )
    elif recovery["level"] == "amber":
        conflicts.append(
            _conflict(
                "RECOVERY_AMBER",
                "warn",
                "恢复黄灯",
                "；".join(recovery["reasons"]),
                "只做恢复跑（≤4km、HR≤%d、%s–%s/km）或休息；质量课降到最低剂量或顺延。"
                % (
                    guardrails.recovery_hr_cap,
                    _pace(guardrails.recovery_pace_fast_sec),
                    _pace(guardrails.recovery_pace_slow_sec),
                ),
                today.isoformat(),
            )
        )

    # Sleep architecture.  Duration already drives the level above; this is the
    # second axis, so it is reported separately instead of being folded into
    # RECOVERY_AMBER.  A green autonomic morning with five fragmented nights
    # must not read as "all clear" just because 6.75 h cleared the duration bar.
    quality = recovery.get("sleep_quality") or {}
    if quality.get("level") == "poor":
        conflicts.append(
            _conflict(
                "SLEEP_ARCHITECTURE_POOR",
                "warn",
                "睡眠时长够，但修复不足",
                "；".join(quality.get("reasons") or []),
                "质量课封顶最低剂量 3×4min，长距离封顶 %.0fkm；今天优先补觉，不补跑量。"
                % guardrails.long_run_min_km,
                today.isoformat(),
            )
        )
    elif quality.get("level") == "fragmented":
        conflicts.append(
            _conflict(
                "SLEEP_ARCHITECTURE_FRAGMENTED",
                "info",
                "睡眠碎片化",
                "；".join(quality.get("reasons") or []),
                "训练不受限，但今晚把入睡时间提前 30min；连续 3 晚睡眠分 <50 就自动封顶剂量。",
                today.isoformat(),
            )
        )

    # Recovery data freshness: a 06:00 brief often runs before the watch syncs.
    wellness_date = (wellness or {}).get("date")
    if wellness_date and wellness_date != today.isoformat():
        conflicts.append(
            _conflict(
                "WELLNESS_STALE",
                "warn",
                "恢复判定不是今天的数据",
                "最近一条健康数据是 %s，不是 %s；晨起 RHR / Body Battery 可能已经变化。"
                % (wellness_date, today.isoformat()),
                "出发前看手表复核：RHR≥49 或 BB<60 改休息；RHR 47–48 或 BB 60–69 只跑 4km/快走。",
                today.isoformat(),
            )
        )

    # Materialization caveat
    if plan.get("warnings"):
        for warning in plan["warnings"]:
            conflicts.append(_conflict("PLAN_MATERIALIZATION", "info", "计划覆盖范围", warning, "只按已物化的日期排课，不要外推未来课表。"))

    # Garmin uses pace targets, not HR
    if any(w.get("sport") == "running" for w in iter_workouts(plan)):
        conflicts.append(
            _conflict(
                "PACE_TARGET_NOT_HR",
                "info",
                "Garmin 课表按配速，不按心率",
                "Garmin 自适应课的目标类型是 pace.zone；你的 P1 闸门与轻松区都以心率定义。",
                "所有跑步课用胸带、按 HR 上限执行；配速只作参考。腕式光学在同速度下会高 6–10 拍，不可用于判定。",
            )
        )

    conflicts.sort(key=lambda c: (SEVERITY_ORDER.get(c["severity"], 9), c.get("date") or ""))
    return conflicts


# --------------------------------------------------------------- prescription
def _is_skipped(workout: Dict[str, Any]) -> bool:
    """A planned session that was not done must not consume the quality budget."""
    status = str(workout.get("status") or "").upper()
    return status in ("NOT_COMPLETE", "SKIPPED", "MISSED")


def _previous_quality(
    plan: Dict[str, Any],
    date_str: str,
    guardrails: Guardrails,
) -> Optional[Dict[str, Any]]:
    """Return the most recent *completed* quality run inside the spacing window."""
    today = parse_date(date_str)
    if not today:
        return None
    prior = []
    for workout in iter_workouts(plan):
        if workout.get("sport") != "running" or not workout.get("is_quality"):
            continue
        if _is_skipped(workout):
            continue
        w_date = parse_date(workout.get("calendar_date"))
        if w_date and w_date < today:
            prior.append((w_date, workout))
    if not prior:
        return None
    last_date, last_workout = max(prior, key=lambda item: item[0])
    if (today - last_date).days < guardrails.quality_spacing_days:
        return last_workout
    return None


def build_prescription(
    plan: Dict[str, Any],
    date_str: str,
    recovery: Dict[str, Any],
    guardrails: Guardrails,
    actual_activities: Optional[List[Dict[str, Any]]] = None,
    recent_longest_km: Optional[float] = None,
    recent_weekly_km: Optional[float] = None,
    last_quality_activity: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    day = find_day(plan, date_str)
    workouts = (day or {}).get("workouts") or []
    running = [w for w in workouts if w.get("sport") == "running"]
    strength = [w for w in workouts if w.get("sport") == "strength_training"]
    rest = [w for w in workouts if w.get("sport") == "rest"]
    actual = actual_activities or []

    result = {
        "date": date_str,
        "recovery_level": recovery.get("level"),
        "garmin": [
            {
                "name": w.get("name"),
                "sport": w.get("sport_label"),
                "duration": w.get("duration_label"),
                "target": w.get("target_label"),
                "summary": w.get("summary"),
                "effect": w.get("effect_label"),
                "phrase": w.get("phrase_label"),
            }
            for w in workouts
        ],
        "actual": [
            {
                "name": a.get("name"),
                "type": a.get("activity_type"),
                "distance_km": round(float(a.get("distance") or 0), 2),
                "duration_min": round(float(a.get("duration") or 0) / 60.0, 1),
                "avg_hr": a.get("average_heart_rate"),
            }
            for a in actual
        ],
        "decision": "rest",
        "headline": "休息",
        "prescription": None,
        "reasons": [],
        "warnings": [],
    }

    if actual:
        result["decision"] = "completed"
        result["headline"] = "今天已经训练过：%s" % "、".join(a.get("name") or "活动" for a in actual)
        result["reasons"].append("本地库已有今天的活动，不再叠加第二次跑步。")
        return result

    gate_date = parse_date(guardrails.gate_test_date)
    today = parse_date(date_str)
    is_gate = bool(gate_date and today and today == gate_date)

    if is_gate:
        metrics = recovery.get("metrics") or {}
        gate_sleep = metrics.get("sleep_hours")
        gate_rhr = metrics.get("rhr")
        gate_pain = metrics.get("pain")
        prerequisites_met = (
            gate_sleep is not None
            and gate_rhr is not None
            and gate_sleep >= guardrails.sleep_green_hours
            and gate_rhr <= guardrails.rhr_green
            and (gate_pain is None or gate_pain < 1)
        )

        if recovery.get("level") == "red":
            result["decision"] = "postpone_gate"
            result["headline"] = "闸门复测顺延：今天是恢复红灯"
            result["prescription"] = {
                "type": "rest",
                "notes": [
                    "完全休息或 20–30min 步行",
                    "把闸门复测移到 RHR≤46、睡眠≥6.5h、BB≥70 的早晨",
                ],
            }
            result["reasons"].extend(recovery.get("reasons") or [])
            return result

        # G1 is a measurement, not a fitness test.  A 6.3 h night or RHR 47
        # invalidates the reading, so postpone instead of "trying anyway".
        if recovery.get("level") in ("amber", "unknown") and not prerequisites_met:
            result["decision"] = "postpone_gate"
            result["headline"] = "闸门复测顺延：前置未满足或数据缺失"
            result["prescription"] = {
                "type": "rest",
                "notes": [
                    "今天不测；完全休息或 20–30min 步行",
                    "G1 前置：睡眠≥%.1fh、RHR≤%d、无疼痛、前一天全休、72h 无质量课、48h 无完整力量"
                    % (guardrails.sleep_green_hours, guardrails.rhr_green),
                    "明早复评；连续不达标就顺延，不把污染读数当基线",
                ],
            }
            blockers = []
            if gate_sleep is None or gate_sleep < guardrails.sleep_green_hours:
                blockers.append(
                    "睡眠 %s < %.1fh"
                    % (
                        "%.1fh" % gate_sleep if gate_sleep is not None else "缺失",
                        guardrails.sleep_green_hours,
                    )
                )
            if gate_rhr is None or gate_rhr > guardrails.rhr_green:
                blockers.append(
                    "RHR %s > %d"
                    % (gate_rhr if gate_rhr is not None else "缺失", guardrails.rhr_green)
                )
            if gate_pain is not None and gate_pain >= 1:
                blockers.append("疼痛 %.0f/10" % gate_pain)
            result["reasons"].append(
                "G1 前置未满足：%s；要求睡眠≥%.1fh、RHR≤%d、无疼痛。"
                % ("、".join(blockers) or "数据不足", guardrails.sleep_green_hours, guardrails.rhr_green)
            )
            result["reasons"].extend(recovery.get("reasons") or [])
            return result

        result["decision"] = "gate_test"
        result["headline"] = "今天做闸门复测（不是普通训练）"
        result["prescription"] = {
            "type": "gate_test",
            "speed_kmh": guardrails.gate_test_speed_kmh,
            "duration_min": guardrails.gate_test_duration_min,
            "hr_target": guardrails.gate_test_hr_target,
            "hr_amber": guardrails.gate_test_hr_amber,
            "protocol": [
                "跑步机 1% 坡度",
                "%.1f km/h（%s/km）" % (guardrails.gate_test_speed_kmh, _pace(3600.0 / guardrails.gate_test_speed_kmh)),
                "胸带，开跑前打湿电极、静置 30 秒",
                "记录室温（温度计，不用手表温度）",
                "取第 10–30 分钟逐秒心率均值",
                "折 22°C：HR22 = HR + %.2f × (22 − T)" % guardrails.gate_test_hr_per_degree,
            ],
            "notes": [
                "目标 ≤%d 绿灯；%d–%d 黄灯只开最低剂量；≥%d 红灯回轻松区"
                % (
                    guardrails.gate_test_hr_target,
                    guardrails.gate_test_hr_target + 1,
                    guardrails.gate_test_hr_amber,
                    guardrails.gate_test_hr_amber + 1,
                ),
                "48h 内无完整力量；72h 内无质量课；前一天完全休息；测试前 3 小时不喝咖啡",
            ],
        }
        if recovery.get("level") == "amber":
            result["prescription"]["notes"].append(
                "恢复黄灯但睡眠/RHR 达标：BB/HRV 未全绿，测前再复核；不适就顺延"
            )
            result["reasons"].extend(recovery.get("reasons") or [])
        result["reasons"].append("今天是 P1 闸门复测日，优先级高于 Garmin 课表。")
        return result

    if gate_date and today and today == gate_date - _dt.timedelta(days=1):
        result["decision"] = "rest"
        result["headline"] = "闸门前一天：完全休息"
        result["prescription"] = {
            "type": "rest",
            "notes": [
                "不跑、不力量；可 20–30min 步行",
                "明早闸门：跑步机 1%% 坡度、%.1fkm/h、%dmin、胸带；目标 ≤%d（折 22°C）"
                % (guardrails.gate_test_speed_kmh, guardrails.gate_test_duration_min, guardrails.gate_test_hr_target),
                "今晚目标睡眠 ≥6.5h；测试前 3 小时不喝咖啡",
            ],
        }
        result["reasons"].append("P1 闸门前一天休息，避免残余疲劳污染测量。")
        return result

    if recovery.get("level") == "red":
        result["decision"] = "rest"
        result["headline"] = "恢复红灯：今天休息"
        result["prescription"] = {
            "type": "rest",
            "notes": ["不跑、不力量；可 20–30min 步行", "补水、补觉，目标今晚 ≥6.5h"],
        }
        result["reasons"].extend(recovery.get("reasons") or [])
        return result

    # P1 periodization overlay.  The current block's long run and threshold
    # sessions are pinned in guardrails.p1_sessions because Garmin only
    # materializes two weeks and may put a base run on a P1 long-run day.
    p1_type = (guardrails.p1_sessions or {}).get(date_str)
    if p1_type == "rest":
        result["decision"] = "rest"
        result["headline"] = "P1 计划：今天全休"
        result["prescription"] = {"type": "rest", "notes": ["不跑、不力量；可 20–30min 步行"]}
        result["reasons"].append("P1 周期化把 %s 定为全休日。" % date_str)
        return result
    if p1_type == "strength":
        # P1 owns the day: a Garmin quality session must not sneak in.
        running = []
        if not any(not _is_activation(w) for w in strength):
            strength.append(
                {
                    "sport": "strength_training",
                    "name": "P1 力量",
                    "p1_forced": True,
                }
            )
    elif p1_type == "easy":
        # Keep a real Garmin base run, but drop a quality/long session.
        running = [w for w in running if not w.get("is_quality") and not w.get("is_long")]
        if not running:
            running = [
                {
                    "sport": "running",
                    "name": "P1 轻松跑",
                    "is_quality": False,
                    "is_long": False,
                    "target_label": "HR≤%d" % guardrails.easy_hr_cap,
                    "duration_label": "40:00",
                    "projected_distance_km": 6.5,
                    "p1_forced": True,
                }
            ]
    elif p1_type == "long_run":
        running = [w for w in running if not w.get("is_quality")]
        if not any(w.get("is_long") for w in running):
            running.append(
                {
                    "sport": "running",
                    "name": "P1 长距离",
                    "is_long": True,
                    "is_quality": False,
                    "target_label": "HR≤%d" % guardrails.long_run_hr_cap,
                    "duration_label": "%dkm" % guardrails.long_run_min_km,
                    "projected_distance_km": guardrails.long_run_min_km,
                    "p1_forced": True,
                }
            )
    elif p1_type == "quality" and not any(w.get("is_quality") for w in running):
        running.append(
            {
                "sport": "running",
                "name": "P1 阈值课",
                "is_quality": True,
                "is_long": False,
                "target_label": "%d–%d" % (
                    guardrails.quality_interval_hr_floor,
                    guardrails.threshold_hr_target,
                ),
                "duration_label": "%d×4min" % (guardrails.quality_work_min // 4),
                "projected_distance_km": 8.0,
                "p1_forced": True,
            }
        )

    # Garmin rest day (a P1 overlay above may have added running or strength)
    if (not workouts or rest) and not running and not strength:
        result["decision"] = "rest"
        result["headline"] = "Garmin 安排休息：今天不跑"
        result["prescription"] = {"type": "rest", "notes": ["可 20–30min 步行或拉伸"]}
        result["reasons"].append("Garmin 把今天标为休息日。")
        return result

    # Running first
    if running:
        quality = [w for w in running if w.get("is_quality")]
        long_run = [w for w in running if w.get("is_long")]
        easy = [w for w in running if not w.get("is_quality") and not w.get("is_long")]
        full_strength = [w for w in strength if not _is_activation(w)]

        # A gate is a measurement, and a measurement needs a clean 72 h.  The
        # conflict engine already reports GATE_CONFLICT, but a report is not a
        # prescription: without this branch 12/17 (48 h before the 12/19 gate)
        # still opened a full 4x4 threshold session.  The gate wins.
        if quality and gate_date and today:
            hours_to_gate = (gate_date - today).days * 24
            if 0 < hours_to_gate <= guardrails.gate_quality_buffer_hours:
                result["decision"] = "downgrade"
                result["headline"] = "闸门前 %d 小时：质量课改为轻松跑" % hours_to_gate
                result["prescription"] = _easy_prescription(
                    guardrails,
                    distance_km=4.0 if recovery.get("level") != "green" else 5.0,
                    recovery=recovery.get("level") != "green",
                )
                result["reasons"].append(
                    "%s 距 %s 闸门只有 %d 小时；P1 要求测前 %d 小时无质量课。"
                    % (
                        date_str,
                        guardrails.gate_test_date,
                        hours_to_gate,
                        guardrails.gate_quality_buffer_hours,
                    )
                )
                result["reasons"].append(
                    "闸门是可顺延的测量，质量课可以顺延；把这次强度课放到 %s 之后。"
                    % guardrails.gate_test_date
                )
                _add_strength_note(
                    result["prescription"],
                    full_strength,
                    quality=False,
                    recovery_ok=recovery.get("level") == "green",
                )
                return result

        if quality:
            previous_quality = _previous_quality(plan, date_str, guardrails)
            prev_gap_days = None
            prev_label = None
            if previous_quality:
                prev_date = parse_date(previous_quality.get("calendar_date"))
                cur_date = parse_date(date_str)
                prev_gap_days = (cur_date - prev_date).days if prev_date and cur_date else 0
                prev_label = "计划 %s「%s」" % (
                    previous_quality.get("calendar_date"),
                    previous_quality.get("name"),
                )
            # The plan is not evidence of training.  A quality session that was
            # actually run but has since scrolled out of the materialized plan
            # (Garmin only keeps two weeks) must still count toward the 10-day
            # spacing, otherwise the spacing rule silently stops working.
            if last_quality_activity:
                act_date = parse_date(str(last_quality_activity.get("start_time_local") or "")[:10])
                cur_date = parse_date(date_str)
                if act_date and cur_date:
                    act_gap = (cur_date - act_date).days
                    if prev_gap_days is None or act_gap < prev_gap_days:
                        prev_gap_days = act_gap
                        prev_label = "实际 %s「%s」" % (
                            act_date.isoformat(),
                            last_quality_activity.get("workout_name")
                            or last_quality_activity.get("name")
                            or "质量跑",
                        )
            if prev_gap_days is not None and prev_gap_days < guardrails.quality_spacing_days:
                result["decision"] = "downgrade"
                result["headline"] = "质量课间隔不足 %d 天：改为轻松跑" % guardrails.quality_spacing_days
                result["prescription"] = _easy_prescription(
                    guardrails,
                    distance_km=4.0 if recovery.get("level") != "green" else 6.0,
                    recovery=recovery.get("level") != "green",
                )
                result["reasons"].append(
                    "上次质量课是 %s，距今 %d 天；P1 要求 ≥%d 天。"
                    % (prev_label, prev_gap_days, guardrails.quality_spacing_days)
                )
                result["reasons"].append("今天不做第二次质量刺激；轻松跑或恢复跑即可。")
                _add_strength_note(result["prescription"], full_strength, quality=False, recovery_ok=recovery.get("level") == "green")
                return result

            metrics = recovery.get("metrics") or {}
            dose = quality_dose(
                recovery,
                guardrails,
                metrics.get("sleep_hours"),
                metrics.get("rhr"),
            )
            if dose["mode"] == "skip":
                result["decision"] = "downgrade"
                result["headline"] = "把质量课降级为恢复跑（%s）" % dose["reason"]
                result["prescription"] = _easy_prescription(guardrails, distance_km=4.0, recovery=True)
                result["reasons"].append("质量课的睡眠/RHR 开关未通过；P1 优先恢复。")
                result["reasons"].extend(recovery.get("reasons") or [])
                _add_strength_note(result["prescription"], full_strength, quality=False, recovery_ok=False)
                return result

            if dose["mode"] == "reduced":
                result["decision"] = "quality_reduced"
                result["headline"] = "质量课最低剂量：3×4min，目标 %d / 封顶 %d" % (
                    guardrails.threshold_hr_target,
                    dose["hr_cap"],
                )
                result["prescription"] = {
                    "type": "quality",
                    "structure": dose["structure"],
                    "work_min": dose["work_min"],
                    "hr_floor": dose["hr_floor"],
                    "hr_target": guardrails.threshold_hr_target,
                    "hr_cap": dose["hr_cap"],
                    "cadence": guardrails.cadence_target,
                    "notes": [
                        "恢复黄灯：只做最低剂量 3×4min，HR≤%d" % dose["hr_cap"],
                        "用胸带；工作段目标 %d，到 %d 就降速，不追配速"
                        % (guardrails.threshold_hr_target, dose["hr_cap"]),
                        "睡眠<%.0fh 或 RHR>%d 改 4km 恢复跑；质量课前 48h 不做完整力量"
                        % (guardrails.sleep_quality_floor_hours, guardrails.rhr_quality_ceiling),
                    ],
                }
                result["reasons"].append("恢复黄灯，但睡眠/RHR 允许最低有效剂量。")
                result["reasons"].extend(recovery.get("reasons") or [])
                _add_strength_note(result["prescription"], full_strength, quality=True)
                return result

            result["decision"] = "quality"
            result["headline"] = "质量课：4×4min，目标 %d / 封顶 %d" % (
                guardrails.threshold_hr_target,
                guardrails.threshold_hr_cap,
            )
            result["prescription"] = {
                "type": "quality",
                "structure": dose["structure"],
                "work_min": dose["work_min"],
                "hr_floor": dose["hr_floor"],
                "hr_target": guardrails.threshold_hr_target,
                "hr_cap": dose["hr_cap"],
                "cadence": guardrails.cadence_target,
                "notes": [
                    "用胸带；工作段目标 %d，不是 %d；%d 是保险丝"
                    % (guardrails.threshold_hr_target, guardrails.threshold_hr_cap, guardrails.threshold_hr_cap),
                    "每组 ≤%d，末组 ≤%d；90s 恢复 ≤150；步频 ≥184"
                    % (guardrails.threshold_hr_target, guardrails.threshold_hr_target + 2),
                    "连续 2 次绿灯才进下一档：3×6 → 2×10 → 4×5",
                    "质量课前 48h 不做完整力量；与上次质量课间隔 ≥%d 天"
                    % guardrails.quality_spacing_days,
                ],
            }
            result["reasons"].append("恢复绿灯，且距上次质量课 ≥%d 天。" % guardrails.quality_spacing_days)
            if any(w.get("p1_forced") for w in quality):
                result["reasons"].append("P1 计划把 %s 定为阈值课（Garmin 未排）。" % date_str)
            _add_strength_note(result["prescription"], full_strength, quality=True)
            return result

        if long_run:
            if recovery.get("level") != "green":
                metrics = recovery.get("metrics") or {}
                mild_amber = (
                    recovery.get("level") == "amber"
                    and (
                        metrics.get("sleep_hours") is None
                        or metrics.get("sleep_hours") >= guardrails.sleep_quality_floor_hours
                    )
                    and (
                        metrics.get("rhr") is None
                        or metrics.get("rhr") <= guardrails.rhr_quality_ceiling
                    )
                )
                if mild_amber:
                    result["decision"] = "easy_run"
                    result["headline"] = "长距离降级为 10km 轻松（恢复黄灯）"
                    result["prescription"] = _easy_prescription(
                        guardrails, distance_km=10.0, recovery=False
                    )
                    result["reasons"].append(
                        "恢复黄灯但睡眠≥%.1fh、RHR≤%d：长距离改为 10km 轻松，不补距离。"
                        % (guardrails.sleep_quality_floor_hours, guardrails.rhr_quality_ceiling)
                    )
                    result["reasons"].extend(recovery.get("reasons") or [])
                    _add_strength_note(
                        result["prescription"],
                        full_strength,
                        quality=False,
                        recovery_ok=False,
                    )
                    return result
                result["decision"] = "downgrade"
                result["headline"] = "长距离降级为恢复跑（恢复未到绿灯）"
                result["prescription"] = _easy_prescription(guardrails, distance_km=4.0, recovery=True)
                result["reasons"].append("Garmin 安排长距离，但今天恢复未到绿灯；P1 优先恢复。")
                result["reasons"].extend(recovery.get("reasons") or [])
                return result
            result["decision"] = "long_run"
            result["headline"] = "长距离：16–20km，HR≤%d，禁止加速" % guardrails.long_run_hr_cap
            distance = _long_run_distance(long_run[0], guardrails, recent_longest_km)
            share_note = None
            # A fragmented week caps the long run too.  The long run is the
            # other session that spends repair capacity; 18 km on five
            # fragmented nights is a debt, not a stimulus.  Cap at the P1 floor
            # so the aerobic work still happens without the extra load.
            architecture = recovery.get("sleep_quality") or {}
            sleep_cap_note = None
            if architecture.get("dose_ceiling") == "reduced" and distance > guardrails.long_run_min_km:
                sleep_cap_note = (
                    "睡眠%s（%s）：长距离封顶 %.1fkm，不再加量；先把睡眠补回来。"
                    % (
                        architecture.get("label") or "修复不足",
                        "；".join((architecture.get("reasons") or [])[:2]) or "-",
                        guardrails.long_run_min_km,
                    )
                )
                distance = guardrails.long_run_min_km
            if recent_weekly_km and recent_weekly_km > 0:
                share_cap = round(recent_weekly_km * guardrails.long_run_share_max, 1)
                if distance > share_cap:
                    floor = guardrails.long_run_min_km
                    share_note = (
                        "本周跑量 %.1fkm，长距离占周量上限 %.0f%% = %.1fkm；"
                        "本周保持 %.1fkm 下限（%.0f%%），不要再加其他跑量。"
                        % (
                            recent_weekly_km,
                            guardrails.long_run_share_max * 100.0,
                            share_cap,
                            floor,
                            floor / recent_weekly_km * 100.0,
                        )
                    )
                    distance = round(max(floor, share_cap), 1)
            result["prescription"] = {
                "type": "long_run",
                "distance_km": distance,
                "pace_range": "%s–%s/km"
                % (_pace(guardrails.long_run_pace_fast_sec), _pace(guardrails.long_run_pace_slow_sec)),
                "hr_cap": guardrails.long_run_hr_cap,
                "cadence": guardrails.cadence_target,
                "notes": [
                    "首选 %s–%s/km；任何 1km 不快于 %s/km"
                    % (
                        _pace(guardrails.long_run_preferred_fast_sec),
                        _pace(guardrails.long_run_preferred_slow_sec),
                        _pace(guardrails.long_run_pace_floor_sec),
                    ),
                    "末 3km 不快于前 3km；不做加速跑",
                    "从 16km 起演练比赛补给：km5/10/15 各 30g 碳水，每站 150–250ml 水",
                ]
                + ([share_note] if share_note else [])
                + ([sleep_cap_note] if sleep_cap_note else []),
            }
            if long_run[0].get("p1_forced"):
                result["reasons"].append(
                    "P1 计划把 %s 定为长距离（Garmin 未排或只排基础课）；按 %dkm 下限执行。"
                    % (date_str, guardrails.long_run_min_km)
                )
            else:
                result["reasons"].append(
                    "Garmin 长距离只排 %s（约 %.1fkm）；P1 v2 长距离 16–20km，按近 28 天最长跑 +5%% 排 %.1fkm。"
                    % (long_run[0].get("duration_label"), float(long_run[0].get("projected_distance_km") or 0), result["prescription"]["distance_km"])
                )
                result["reasons"].append("Garmin 目标 %s 太快；按 P1 心率与配速下限执行。" % long_run[0].get("target_label"))
            _add_strength_note(result["prescription"], full_strength, quality=False)
            return result

        # Easy / base
        is_recovery = recovery.get("level") != "green"
        distance = _easy_distance(easy[0] if easy else running[0], guardrails)
        if is_recovery:
            distance = min(distance, 4.0)
        result["decision"] = "easy_run"
        result["prescription"] = _easy_prescription(guardrails, distance_km=distance, recovery=is_recovery)
        if is_recovery:
            result["headline"] = "恢复跑：HR≤%d，%.1fkm 即可" % (result["prescription"]["hr_cap"], distance)
        else:
            result["headline"] = "轻松跑：按 HR≤%d，不追 Garmin 配速" % guardrails.easy_hr_cap
        if easy and easy[0].get("p1_forced"):
            result["reasons"].append(
                "P1 计划把 %s 定为轻松跑；Garmin 的强度课已让位。" % date_str
            )
        else:
            result["reasons"].append("Garmin 基础课目标 %s 落在灰区；按 P1 轻松区执行。" % (easy[0].get("target_label") if easy else running[0].get("target_label")))
        if any(_is_activation(w) for w in strength):
            result["reasons"].append("Garmin 的跑前激活不计入每周 2 次力量；恢复黄灯时跳过。")
        # The single biggest sleep lever this athlete has is the start hour:
        # corr(start_hour, sleep_h) = -0.37 over 23 nights, and >=19:00 starts
        # average 5.44 h against 6.24 h for earlier ones.  Surfacing it on a
        # fragmented morning is worth more than any dose tweak.
        architecture = recovery.get("sleep_quality") or {}
        if architecture.get("level") in ("fragmented", "poor"):
            result["prescription"]["notes"].append(
                "起跑不晚于 %d:00：19:00 后起跑当晚平均只睡 5.44h（早于 19:00 是 6.24h，n=23）。"
                % guardrails.late_run_hour
            )
        _add_strength_note(result["prescription"], full_strength, quality=False, recovery_ok=not is_recovery)
        return result

    # Strength-only day
    if strength:
        full = [w for w in strength if not _is_activation(w)]
        if full and recovery.get("level") != "green":
            result["decision"] = "activation"
            result["headline"] = "恢复未到绿灯：完整力量顺延"
            result["prescription"] = {
                "type": "activation",
                "duration_min": 10,
                "notes": [
                    "只做 10min 动态活动/拉伸；不做完整力量",
                    "完整力量移到 RHR≤46、睡眠≥6.5h、BB≥70 的绿灯日",
                    "不计入每周 2 次力量",
                ],
            }
            result["reasons"].append("恢复%s：P1 优先恢复，完整力量不硬顶。" % recovery.get("label", "未到绿灯"))
            if any(w.get("p1_forced") for w in full):
                result["reasons"].append("P1 计划把 %s 定为力量日；今天只做 10min 激活。" % date_str)
            result["reasons"].extend(recovery.get("reasons") or [])
            return result
        if full:
            result["decision"] = "strength"
            result["headline"] = "力量课：30–40min，质量课前 48h 不做"
            if any(w.get("p1_forced") for w in full):
                result["reasons"].append("P1 计划把 %s 定为力量日；Garmin 的跑步课已让位。" % date_str)
            result["prescription"] = {
                "type": "strength",
                "duration_min": 35,
                "exercises": [
                    "提踵 3×20–30/单边",
                    "单腿硬拉 3×20/单边",
                    "弓步抬膝 3×20/单边",
                    "侧平板 2×45s/边；死虫 2×10/边",
                ],
                "notes": [
                    "不计入跑量",
                    "与质量课至少间隔 48h；闸门前 48h 只做 30min 或跳过",
                ],
            }
            if not any(w.get("p1_forced") for w in full):
                result["reasons"].append("Garmin 安排完整力量课；用 P1 的跑者专项动作替换。")
            return result
        result["decision"] = "activation"
        result["headline"] = "跑前激活：5–10min 即可，不算力量课"
        result["prescription"] = {
            "type": "activation",
            "duration_min": 10,
            "notes": ["只做动态激活/髋踝活动", "恢复黄灯/红灯时跳过"],
        }
        result["reasons"].append("Garmin 的跑前激活是低负荷激活，不计入每周 2 次力量。")
        return result

    result["headline"] = "今天没有可执行课"
    return result


def _easy_prescription(guardrails: Guardrails, distance_km: float, recovery: bool) -> Dict[str, Any]:
    hr_cap = guardrails.recovery_hr_cap if recovery else guardrails.easy_hr_cap
    pace_fast = guardrails.recovery_pace_fast_sec if recovery else guardrails.easy_pace_fast_sec
    pace_slow = guardrails.recovery_pace_slow_sec if recovery else guardrails.easy_pace_slow_sec
    return {
        "type": "easy_run",
        "distance_km": round(distance_km, 1),
        "pace_range": "%s–%s/km" % (_pace(pace_fast), _pace(pace_slow)),
        "hr_cap": hr_cap,
        "cadence": guardrails.cadence_target,
        "notes": [
            "HR %d 是硬上限，不是平均值" % hr_cap,
            "任何 1km 不快于 %s/km" % _pace(pace_fast),
            "跑完不喘、不出大汗才算恢复跑",
        ]
        + (
            [
                "晨起 RHR 47–48 或 BB 60–69：4km/快走；RHR≥49 或 BB<60：改休息",
                "恢复黄灯不加距离、不做加速跑",
            ]
            if recovery
            else []
        ),
    }


def _add_strength_note(
    prescription: Optional[Dict[str, Any]],
    full_strength: List[Dict[str, Any]],
    quality: bool,
    recovery_ok: bool = True,
) -> None:
    """Tell the athlete about a same-day strength session instead of hiding it."""
    if not prescription or not full_strength:
        return
    notes = prescription.setdefault("notes", [])
    if not recovery_ok:
        notes.append("今天另有完整力量课：恢复未到绿灯，完整力量顺延；只做 10min 活动/拉伸。")
    elif quality:
        notes.append("今天另有完整力量课：质量课优先，完整力量移到明天或质量课后 24h 之外。")
    else:
        notes.append("今天另有完整力量课：30–40min，跑后或另一时段完成；不计入跑量。")


def _easy_distance(workout: Dict[str, Any], guardrails: Guardrails) -> float:
    projected = float(workout.get("projected_distance_km") or 0)
    if projected <= 0:
        return 6.0
    # Garmin's TRAINING_READINESS_BASE explicitly says "you look fatigued, keep
    # it easy" — cap it at 5 km even on a green morning.
    if workout.get("phrase") == "TRAINING_READINESS_BASE":
        return max(4.0, min(5.0, round(projected, 1)))
    return max(5.0, min(8.0, round(projected, 1)))


def _p1_long_run_km(recent_longest_km: Optional[float], guardrails: Guardrails) -> float:
    if not recent_longest_km:
        return guardrails.long_run_min_km
    return max(
        guardrails.long_run_min_km,
        min(guardrails.long_run_max_km, float(recent_longest_km) * 1.05),
    )


def _long_run_distance(
    workout: Dict[str, Any],
    guardrails: Guardrails,
    recent_longest_km: Optional[float] = None,
) -> float:
    """P1 v2 long run = 5% over the recent 28-day longest run, clamped 16-20 km.

    Garmin's own projection is usually shorter (it prescribes time, not the P1
    template); take the larger of the two so a cutback week never silently
    shortens the long run below the 16 km floor.  The 45% weekly-share cap is
    applied by the caller, but never below the 16 km floor.
    """
    projected = float(workout.get("projected_distance_km") or 0)
    base = _p1_long_run_km(recent_longest_km, guardrails)
    return round(
        max(
            guardrails.long_run_min_km,
            min(guardrails.long_run_max_km, max(projected, base)),
        ),
        1,
    )


def _p1_week_km(
    week: Dict[str, Any], guardrails: Guardrails
) -> Optional[float]:
    """The week's running volume as *P1* will actually run it.

    The volume caps exist to protect the athlete from too much running, so they
    must be judged on the week that will actually be run.  Garmin's projection
    is not that week: on 12/15 it still listed an 18.03 km long run on 12/19,
    which is the gate day, so the engine reported 47.3 km and a WEEKLY_VOLUME
    breach for a week whose real plan is ~39 km.  A conflict that fires on a
    session the prescription already cancelled is noise, and noise is what
    teaches people to ignore the real warnings.

    So a P1-owned day is *replaced*, not merely subtracted: removing Garmin's
    18 km without adding back the 5 km gate would understate the week and flip
    a different false alarm (LONG_RUN_SHARE at 65% of 25.9 km).

    Returns ``None`` when no day in the week is P1-owned, so the caller keeps
    Garmin's projection untouched.
    """
    p1_sessions = guardrails.p1_sessions or {}
    gate_date = guardrails.gate_test_date
    # Nominal P1 distances.  These are the midpoints of the dose bands in
    # references/coaching-guardrails.md, used only for a weekly volume estimate;
    # the day's exact distance still comes from the prescription.
    nominal = {
        "easy": 6.0,
        "quality": 8.0,
        "long_run": guardrails.long_run_min_km,
        "strength": 0.0,
        "rest": 0.0,
        "gate": guardrails.gate_test_speed_kmh * guardrails.gate_test_duration_min / 60.0,
    }
    by_date = {}  # type: Dict[str, float]
    for workout in week.get("workouts") or []:
        if workout.get("sport") != "running":
            continue
        date_str = workout.get("calendar_date")
        if not date_str:
            continue
        by_date[date_str] = by_date.get(date_str, 0.0) + float(
            workout.get("projected_distance_km") or 0
        )

    # Walk the calendar, not the workout list: a day P1 owns can be a day Garmin
    # left empty (12/14 had no Garmin workout at all), and those kilometres
    # still count toward the week.
    start = parse_date(week.get("start"))
    end = parse_date(week.get("end"))
    if not start or not end:
        return None
    total = 0.0
    owned = False
    day = start
    while day <= end:
        date_str = day.isoformat()
        p1_kind = p1_sessions.get(date_str)
        if gate_date and date_str == gate_date:
            p1_kind = "gate"
        if p1_kind:
            owned = True
            total += nominal.get(p1_kind, 0.0)
        else:
            total += by_date.get(date_str, 0.0)
        day += _dt.timedelta(days=1)
    return round(total, 1) if owned else None


def _p1_kind_for(workout: Dict[str, Any], guardrails: Guardrails) -> Optional[str]:
    """The P1 day type pinned to this workout's date, gate included.

    Returns ``None`` when P1 has not claimed the day, so the caller knows
    Garmin's session is the one that will be run.
    """
    date_str = workout.get("calendar_date")
    if not date_str:
        return None
    if guardrails.gate_test_date and date_str == guardrails.gate_test_date:
        return "gate"
    return (guardrails.p1_sessions or {}).get(date_str)


def _p1_replaces(workout: Dict[str, Any], guardrails: Guardrails) -> bool:
    """True when P1 owns this day and will not run Garmin's session as written.

    "Owns the day" is about *dose*, not about the session's category label.
    Garmin's 12/15 base run is a 56-minute 5:19–6:00/km session; P1's easy
    prescription for the same day is HR≤133 at 6:35–6:45/km.  Both are called
    "easy", but they are not the same training, so the grey-zone counter must
    not read Garmin's target as the one that gets run.

    This is the per-workout half of :func:`_p1_week_km`.  Both exist because a
    P1-pinned day silently invalidates a Garmin row that a rule then reads as if
    it were going to happen: on 12/15 Garmin still carried a 18.03 km long run
    on 12/19, which is the gate day, and LONG_RUN_SHARE duly warned that a
    16.9 km long run was 48% of a 35 km week -- a week with no long run in it.
    """
    p1_kind = _p1_kind_for(workout, guardrails)
    if not p1_kind:
        return False
    if p1_kind in ("rest", "gate", "strength"):
        # The whole day is P1's: a 30-minute gate test or a rest day is not
        # Garmin's long run / quality session under another name.
        return True
    if p1_kind == "easy":
        # P1 easy is a HR-capped recovery run, never Garmin's grey-zone base
        # pace and never a quality or long session.
        return True
    if p1_kind == "quality":
        return not bool(workout.get("is_quality"))
    if p1_kind == "long_run":
        # P1 owns the distance and HR cap (16-20 km, <=146), even if Garmin
        # also labelled the day a long run with a shorter 11 km projection.
        return True
    return True


def _grey_zone_count(week: Dict[str, Any], guardrails: Guardrails) -> int:
    count = 0
    for workout in week.get("workouts") or []:
        if workout.get("sport") != "running" or workout.get("is_quality") or workout.get("is_long"):
            continue
        # A base session P1 has already overridden with HR-capped easy running
        # is not grey-zone work.  Counting it made the gate week look like it
        # carried three mid-intensity sessions when all three are easy runs.
        if _p1_replaces(workout, guardrails):
            continue
        target = workout.get("target") or {}
        fast = target.get("fast_sec_per_km")
        slow = target.get("slow_sec_per_km")
        if fast and slow and (fast + slow) / 2.0 < guardrails.grey_zone_fast_sec:
            count += 1
    return count


def _is_activation(workout: Dict[str, Any]) -> bool:
    phrase = workout.get("phrase") or ""
    name = workout.get("name") or ""
    return "PRE_RUN_ACTIVATION" in phrase or "激活" in name


def _pace(seconds: float) -> str:
    seconds = int(round(seconds))
    return "%d:%02d" % (seconds // 60, seconds % 60)


def _format_gap(seconds: int) -> str:
    sign = "+" if seconds >= 0 else "-"
    seconds = abs(int(seconds))
    return "%s%d:%02d" % (sign, seconds // 60, seconds % 60)
