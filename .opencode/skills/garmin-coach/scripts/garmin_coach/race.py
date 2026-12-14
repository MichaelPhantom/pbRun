"""Race execution plans derived from the athlete's own race data (v2).

Four races anchor the rules (2025-11 -> 2026-12):

  2025-11-29  10k  49:42   4:58/km  HR 171/179  negative split, conservative
  2026-03-15  half 1:43:42 4:55/km  HR 172/178  0% >= LTHR, textbook pacing
  2026-10-18  10k  46:18   4:38/km  HR 176/188  peak, 25 C
  2026-11-01  half 1:49:30 5:11/km  HR 177/187  49% >= LTHR, +23 s/km fade

The lesson is not "run harder": the PB half never touched 180, while the
slower half spent 49% of its time at or above LTHR.  v2 therefore encodes:

  * a 4:55-5:00/km cool-weather half band, 5:05-5:10/km at 22 C;
  * a first-kilometre cap and a negative-split segment plan;
  * half HR: first half <=176, whole race <=174, absolute max 182;
  * heat adjustment of +0.8 / +0.6 / +0.5 s/km per degree C for half / 10k /
    5k, capped at +20 s/km, with the HR ceilings unchanged;
  * explicit fueling and abort rules.

The 11/01 failure was not a fitness loss.  It was 22 C, 4:57/km for the first
10 km (99% LTHR), and an empty tank after 14 km.  The plans below make that
mistake difficult to repeat.
"""
from __future__ import annotations

import datetime as _dt
from typing import Any, Dict, List, Optional, Tuple

from .rules import Guardrails

HALF_KM = 21.0975

# 22 C - 15 C baseline at 0.8 s/km/degree = 5.6 s/km.  Above this the warm
# anchor (5:05-5:10) is the starting band; it is a hard floor, not a value
# derived by extrapolating the cool band (that extrapolation produced 5:01,
# which is the pace that blew up on 11/01).
_WARM_DELTA = 5.6
TEN_K_KM = 10.0
FIVE_K_KM = 5.0


# --------------------------------------------------------------------- helpers
def _pace(seconds: float) -> str:
    seconds = int(round(seconds))
    return "%d:%02d" % (seconds // 60, seconds % 60)


def _pace_range(fast: float, slow: float) -> str:
    return "%s–%s/km" % (_pace(fast), _pace(slow))


def _goal_shape(
    goal_pace: float,
    delta: float,
    first_half_hr_cap: int,
    max_hr: int,
) -> List[Dict[str, Any]]:
    """Split a *goal* pace into the 0-5 / 5-15 / 15-21.1 negative split.

    The default card is built from the current PB shape, so a goal race card
    used to prescribe 4:55-5:00/km even when the athlete was chasing 4:42 --
    the goal could never appear in the segments, no matter what the checkpoint
    said.  When the goal is feasible the segments must add up to the goal.

    Shape: first 5 km 2 s/km slower than goal (no hero start), middle 10 km at
    goal, last 6.1 km 2 s/km faster (only with something left).  The average of
    the three legs is the goal pace, so the card and the target cannot diverge.
    """
    s0 = (goal_pace + 2 + delta, goal_pace + 3 + delta)
    s1 = (goal_pace + delta, goal_pace + 1 + delta)
    s2 = (goal_pace - 2 + delta, goal_pace - 1 + delta)
    return [
        _segment("0–5km", s0[0], s0[1], first_half_hr_cap - 2, "不冲；人群里也不追"),
        _segment("5–15km", s1[0], s1[1], first_half_hr_cap, "稳住；不因感觉好而加速"),
        _segment(
            "15–21.1km",
            s2[0],
            s2[1],
            first_half_hr_cap + 2,
            "有余力才加；任何时刻最高 %d" % max_hr,
        ),
    ]


def format_time(seconds: float) -> str:
    seconds = int(round(seconds))
    if seconds >= 3600:
        return "%d:%02d:%02d" % (seconds // 3600, (seconds % 3600) // 60, seconds % 60)
    return "%d:%02d" % (seconds // 60, seconds % 60)


def riegel_equivalent(
    time_sec: float,
    from_km: float,
    to_km: float,
    exponent: float = 1.06,
) -> float:
    """Riegel equivalence between two race distances.

    The 1.06 exponent is the endurance baseline; it is a sanity check, not a
    promise.  Use it to compare a 10 km result with a half marathon, never to
    prescribe half-marathon pace directly from a 10 km PB.
    """
    if from_km <= 0 or to_km <= 0:
        raise ValueError("distances must be positive")
    if time_sec <= 0:
        raise ValueError("time must be positive")
    if exponent <= 0:
        raise ValueError("exponent must be positive")
    return float(time_sec) * (float(to_km) / float(from_km)) ** float(exponent)


def heat_delta(
    temp_c: float,
    per_degree_c: float,
    base_temp_c: float = 15.0,
    cap_sec: float = 20.0,
) -> float:
    """Seconds per km added above the 15 C baseline, capped.

    The ceiling matters: at 30 C the raw half-marathon adjustment would be
    12 s/km, at 40 C 20 s/km.  Beyond that the race is a survival event, not a
    pace-execution event, so the pace band stops widening and the HR ceiling
    plus the abort rules take over.
    """
    return max(
        0.0,
        min(float(cap_sec), (float(temp_c) - float(base_temp_c)) * float(per_degree_c)),
    )


def _heated(fast: float, slow: float, delta: float) -> Tuple[int, int]:
    return int(round(fast + delta)), int(round(slow + delta))


def _segment(label: str, fast: float, slow: float, hr_cap: int, note: str = "") -> Dict[str, Any]:
    return {
        "label": label,
        "pace_fast_sec": int(round(fast)),
        "pace_slow_sec": int(round(slow)),
        "pace_label": _pace_range(fast, slow),
        "hr_cap": int(hr_cap),
        "note": note,
    }


def _validate_goal(goal_sec: Optional[int]) -> None:
    if goal_sec is not None and float(goal_sec) <= 0:
        raise ValueError("goal time must be positive")


# ------------------------------------------------------------------- fueling
def _half_fueling() -> List[str]:
    return [
        "赛前 2–3h：30–40g 碳水（米饭/面包/香蕉）+ 500ml 水",
        "起跑前 15min：150–250ml 水或运动饮料",
        "km5 / km10 / km15：各 30g 碳水（胶/软糖）",
        "每个补给站：150–250ml 水；22°C 以上每站都喝，不等渴",
        "比赛日不试新胶、新鞋；长距离从 16km 起演练同一套",
    ]


def _half_abort_rules(g: Guardrails) -> List[str]:
    return [
        "km10 前 HR>%d：立即降 5–8s/km，不要追配速" % g.half_first_half_hr_cap,
        "km15 前 HR>%d：降速到 5:15/km 以外，必要时走水站" % (g.half_max_hr - 2),
        "任何时刻 HR>%d：降 5–8s/km；HR 先到上限就按 HR 跑" % g.half_max_hr,
        "步频<180 且步幅<1.00：先补糖、降速，不硬顶",
        "头晕、发冷、胃痛：先补糖补水，再决定是否完赛",
        "22°C 以上：目标从 PB 改为干净完赛；28°C 以上改为训练课",
    ]


def _ten_k_fueling() -> List[str]:
    return [
        "赛前 2–3h：30g 碳水；起跑前 150–250ml 水",
        "km5 水站抿一口；25°C 以上可带半根胶",
        "不需要像半马一样多点补给，但不要空腹起跑",
    ]


def _ten_k_abort_rules(g: Guardrails) -> List[str]:
    return [
        "km1–2 HR>%d：降 5s/km，前 5km 不追目标" % g.ten_k_first_half_hr_cap,
        "任何时刻 HR>%d：降速，终点前不硬冲" % g.ten_k_max_hr,
        "25°C 以上：前 3km 按 +6s/km 起，后 5km 再看状态",
        "步频<180：先缩短步幅、提高步频，不要用大步幅硬撑",
    ]


def _five_k_fueling() -> List[str]:
    return [
        "不需要赛中补给；赛前 2h 少量碳水，起跑前 150ml 水",
        "热天每个水站抿一口，不要大口灌",
    ]


def _five_k_abort_rules(g: Guardrails) -> List[str]:
    return [
        "km1 HR>%d：降 3–5s/km，第一公里永远最慢" % g.five_k_first_half_hr_cap,
        "任何时刻 HR>%d：降速，5K 也不值得冲爆" % g.five_k_max_hr,
        "步频<182：专注快步频，不要用大步幅代偿",
    ]


# ------------------------------------------------------------------------ half
def half_pace_range(
    temp_c: float,
    guardrails: Guardrails,
    pb_half_sec: Optional[float] = None,
) -> Tuple[int, int]:
    """Cool (<=15 C) 4:55-5:00, warm (>=22 C) 5:05-5:10, +0.8 s/km per degree C.

    Two anchors, and the warm one is a **hard floor**, not a derived value.

    The 03/15 PB was 4:55/km at 12 C.  The 11/01 race ran 4:56/km for the
    first 13 km at 22 C and then faded to 5:28/km.  A linear +0.8 s/km/degree
    extrapolation of the cool band lands on 5:01-5:06 at 22 C, but that is
    exactly the pace that blew up on 11/01 -- the athlete has never held
    5:01 at 22 C for a full half.  The starting band at >=22 C is therefore
    pinned to 5:05-5:10 and never interpolated upward into it.

    `pb_half_sec` lets a fresher half-marathon result move the band.  Without
    it the band is frozen at the 03/15 PB forever, so a goal like 1:39 can
    never become feasible no matter what the checkpoint says.  The measured
    band is still floored by the warm anchor: a fast PB must not silently
    reintroduce 5:00 at 22 C.
    """
    delta = heat_delta(
        temp_c,
        guardrails.heat_half_sec_per_c,
        guardrails.heat_base_temp_c,
        guardrails.heat_cap_sec,
    )
    # Interpolate the two anchors over the 15->22 C transition instead of
    # extrapolating from the cool band alone.  At 22 C this lands exactly on
    # the warm anchor; below 15 C it is the cool anchor; in between it is a
    # straight line, which is what the +0.8 s/km/degree model already implies.
    cool_fast = float(guardrails.half_pace_cool_fast_sec)
    cool_slow = float(guardrails.half_pace_cool_slow_sec)
    warm_fast = float(guardrails.half_pace_warm_fast_sec)
    warm_slow = float(guardrails.half_pace_warm_slow_sec)
    if delta >= _WARM_DELTA:
        fast, slow = warm_fast, warm_slow
        # Above 22 C keep adding heat on top of the warm anchor.  The overall
        # band is still capped at +20 s/km over the cool anchor, so extreme
        # heat cannot drift past the documented ceiling.
        extra = delta - _WARM_DELTA
        cap = float(guardrails.heat_cap_sec)
        return (
            int(round(min(fast + extra, cool_fast + cap))),
            int(round(min(slow + extra, cool_slow + cap))),
        )

    if pb_half_sec:
        # Measured ability: PB pace +- 2 s/km.  The 03/15 PB was 4:55.3/km
        # and the band was 4:55-5:00, i.e. [-1, +4] seconds around it.
        pace = float(pb_half_sec) / HALF_KM
        fast, slow = pace - 1.0, pace + 4.0
    else:
        fast, slow = cool_fast, cool_slow

    if delta <= 0.0:
        return int(round(fast)), int(round(slow))

    # Between 15 and 22 C: interpolate from the cool-anchored band toward the
    # warm anchor, so the result can never exceed (be faster than) the warm
    # floor at 22 C.
    ratio = delta / _WARM_DELTA
    fast = fast + (warm_fast - fast) * ratio
    slow = slow + (warm_slow - slow) * ratio
    return int(round(fast)), int(round(slow))


def heat_note(temp_c: float, guardrails: Guardrails) -> str:
    delta = heat_delta(
        temp_c,
        guardrails.heat_half_sec_per_c,
        guardrails.heat_base_temp_c,
        guardrails.heat_cap_sec,
    )
    if temp_c >= 22.0:
        return (
            "热天：半马配速按 +%.1fs/km 调整到 %s；HR 上限不变，HR 先到就按 HR 跑。"
            % (delta, _pace_range(*half_pace_range(temp_c, guardrails)))
        )
    if temp_c <= 15.0:
        return (
            "凉爽条件：按 %s 跑；HR 前半 ≤%d / 全程 ≤%d / 最高 ≤%d。"
            % (
                _pace_range(guardrails.half_pace_cool_fast_sec, guardrails.half_pace_cool_slow_sec),
                guardrails.half_first_half_hr_cap,
                guardrails.half_hr_cap,
                guardrails.half_max_hr,
            )
        )
    return (
        "过渡温度：按 %s 跑（+%.1fs/km），前 10km 不要追快。"
        % (_pace_range(*half_pace_range(temp_c, guardrails)), delta)
    )


def half_race_plan(
    temp_c: float = 22.0,
    goal_sec: Optional[int] = None,
    guardrails: Optional[Guardrails] = None,
    pb_half_sec: Optional[float] = None,
) -> Dict[str, Any]:
    g = guardrails or Guardrails()
    _validate_goal(goal_sec)
    delta = heat_delta(
        temp_c,
        g.heat_half_sec_per_c,
        g.heat_base_temp_c,
        g.heat_cap_sec,
    )
    fast, slow = half_pace_range(temp_c, g, pb_half_sec)

    goal_pace = None
    goal_feasible = None
    if goal_sec:
        goal_pace = goal_sec / HALF_KM
        # A goal is "feasible" when it is not faster than the current ability
        # band.  Tolerance of 2 s/km keeps a goal that matches the band exactly
        # from being rejected by rounding.
        goal_feasible = goal_pace >= fast - 2

    # Segment shape derived from the resolved ability band, so the card can
    # never prescribe a pace the band itself forbids.  Previously these were
    # hard-coded cool-weather numbers (300/303, 295/300, 290/295) shifted by
    # the heat delta, which produced 5:00 at 22 C no matter what the warm
    # anchor said.  Shape: first 5 km slowest, middle at band pace, last
    # 5-6 km at most 5 s/km faster than the band's fast end.
    if goal_feasible:
        segments = _goal_shape(
            goal_pace, delta, g.half_first_half_hr_cap, g.half_max_hr
        )
    else:
        s0 = (slow, slow + 3)
        s1 = (fast, slow)
        s2 = (fast - 5, fast)
        segments = [
            _segment("0–5km", s0[0], s0[1], g.half_first_half_hr_cap - 2, "不冲；人群里也不追"),
            _segment("5–15km", s1[0], s1[1], g.half_first_half_hr_cap, "稳住；不因感觉好而加速"),
            _segment(
                "15–21.1km",
                s2[0],
                s2[1],
                g.half_first_half_hr_cap + 2,
                "有余力才加；任何时刻最高 %d" % g.half_max_hr,
            ),
        ]
    first_cap = max(
        int(round(g.half_first_km_cap_sec + delta)),
        segments[0]["pace_slow_sec"],
    )

    warnings: List[str] = []
    if goal_sec:
        if not goal_feasible:
            warnings.append(
                "目标均配 %s 快于今天区间 %s；按区间跑，不要用目标配速起跑。"
                % (_pace(goal_pace), _pace_range(fast, slow))
            )
        elif goal_pace > slow + 2:
            warnings.append(
                "目标均配 %s 慢于今天区间 %s；比赛卡按能力配速生成。"
                "若目标是控制完赛，按均配 %s 执行，不要照分段表追快。"
                % (_pace(goal_pace), _pace_range(fast, slow), _pace(goal_pace))
            )
        else:
            warnings.append(
                "分段已按目标均配 %s 生成：前 5km 慢 2s、中段持平、末段快 2s；"
                "目标与分段同源，不会再出现卡片比目标慢的情况。" % _pace(goal_pace)
            )
    if temp_c >= 28.0:
        warnings.append("≥28°C：只建议完赛/训练，不冲 PB；每站补水，HR 优先。")
    elif temp_c >= 22.0:
        warnings.append(
            "22°C 以上：配速已加 %.1fs/km；前 10km 禁止追 4:55，HR 上限不变。" % delta
        )

    return {
        "distance": "half",
        "distance_km": HALF_KM,
        "temp_c": float(temp_c),
        "pace_fast_sec": fast,
        "pace_slow_sec": slow,
        "pace_label": _pace_range(fast, slow),
        "first_km_cap_sec": first_cap,
        "first_km_cap_label": _pace(first_cap),
        "segments": segments,
        "hr_cap": g.half_hr_cap,
        "first_half_hr_cap": g.half_first_half_hr_cap,
        "max_hr": g.half_max_hr,
        "lthr": g.lthr,
        "heat_delta_sec": round(delta, 1),
        "heat_note": heat_note(temp_c, g),
        "goal_sec": goal_sec,
        "goal_pace_sec": round(goal_pace, 1) if goal_pace else None,
        "goal_feasible": goal_feasible,
        "fueling": _half_fueling(),
        "abort_rules": _half_abort_rules(g),
        "warnings": warnings,
    }


# ------------------------------------------------------------------------ 10k
def ten_k_pace_range(temp_c: float, guardrails: Guardrails) -> Tuple[int, int]:
    delta = heat_delta(
        temp_c,
        guardrails.heat_10k_sec_per_c,
        guardrails.heat_base_temp_c,
        guardrails.heat_cap_sec,
    )
    return _heated(
        guardrails.ten_k_pace_cool_fast_sec,
        guardrails.ten_k_pace_cool_slow_sec,
        delta,
    )


def ten_k_race_plan(
    temp_c: float = 22.0,
    goal_sec: Optional[int] = None,
    guardrails: Optional[Guardrails] = None,
) -> Dict[str, Any]:
    g = guardrails or Guardrails()
    _validate_goal(goal_sec)
    delta = heat_delta(
        temp_c,
        g.heat_10k_sec_per_c,
        g.heat_base_temp_c,
        g.heat_cap_sec,
    )
    ability_fast, ability_slow = ten_k_pace_range(temp_c, g)

    warnings: List[str] = []
    goal_pace = None
    goal_feasible = None
    if goal_sec:
        goal_pace = goal_sec / TEN_K_KM
        goal_feasible = goal_pace >= ability_fast - 2
        if not goal_feasible:
            warnings.append(
                "目标 %s（%s/km）快于当前 10K 能力区间 %s；前 5km 按 %s 起，不要用目标配速起跑。"
                % (
                    format_time(goal_sec),
                    _pace(goal_pace),
                    _pace_range(ability_fast, ability_slow),
                    _pace(ability_fast),
                )
            )
        if goal_feasible:
            # Pace to the goal, but never faster than the day's ability band.
            fast = max(ability_fast, int(round(goal_pace)) - 2)
            slow = max(ability_slow, int(round(goal_pace)) + 5)
        else:
            fast, slow = ability_fast, ability_slow
    else:
        fast, slow = ability_fast, ability_slow

    # 10/18 PB shape: conservative first half, fastest around km 9-11.
    seg0 = _heated(fast + 5, slow + 5, 0)
    seg1 = _heated(fast - 5, fast, 0)
    segments = [
        _segment("0–5km", seg0[0], seg0[1], g.ten_k_first_half_hr_cap, "压住；前 5km 不追目标"),
        _segment(
            "5–10km",
            seg1[0],
            seg1[1],
            g.ten_k_max_hr,
            "最后 5km 才放开；最高 %d" % g.ten_k_max_hr,
        ),
    ]
    first_cap = max(
        int(round(g.ten_k_first_km_cap_sec + delta)),
        seg0[1],
    )

    if temp_c >= 25.0:
        warnings.append(
            "25°C 以上：10K 配速已加 %.1fs/km；第一公里放到 5:10 以外，前 3km 不追目标。"
            % delta
        )

    return {
        "distance": "10k",
        "distance_km": TEN_K_KM,
        "temp_c": float(temp_c),
        "pace_fast_sec": fast,
        "pace_slow_sec": slow,
        "pace_label": _pace_range(fast, slow),
        "first_km_cap_sec": first_cap,
        "first_km_cap_label": _pace(first_cap),
        "segments": segments,
        "hr_cap": g.ten_k_first_half_hr_cap,
        "first_half_hr_cap": g.ten_k_first_half_hr_cap,
        "max_hr": g.ten_k_max_hr,
        "lthr": g.lthr,
        "heat_delta_sec": round(delta, 1),
        "heat_note": "10K 比半马短，热影响小，但第一公里仍要慢；HR 上限不变。",
        "goal_sec": goal_sec,
        "goal_pace_sec": round(goal_pace, 1) if goal_pace else None,
        "goal_feasible": goal_feasible,
        "fueling": _ten_k_fueling(),
        "abort_rules": _ten_k_abort_rules(g),
        "warnings": warnings,
    }


# ------------------------------------------------------------------------- 5k
def five_k_pace_range(temp_c: float, guardrails: Guardrails) -> Tuple[int, int]:
    delta = heat_delta(
        temp_c,
        guardrails.heat_5k_sec_per_c,
        guardrails.heat_base_temp_c,
        guardrails.heat_cap_sec,
    )
    return _heated(
        guardrails.five_k_pace_cool_fast_sec,
        guardrails.five_k_pace_cool_slow_sec,
        delta,
    )


def five_k_race_plan(
    temp_c: float = 22.0,
    goal_sec: Optional[int] = None,
    guardrails: Optional[Guardrails] = None,
) -> Dict[str, Any]:
    g = guardrails or Guardrails()
    _validate_goal(goal_sec)
    delta = heat_delta(
        temp_c,
        g.heat_5k_sec_per_c,
        g.heat_base_temp_c,
        g.heat_cap_sec,
    )
    ability_fast, ability_slow = five_k_pace_range(temp_c, g)

    warnings: List[str] = []
    goal_pace = None
    goal_feasible = None
    if goal_sec:
        goal_pace = goal_sec / FIVE_K_KM
        goal_feasible = goal_pace >= ability_fast - 2
        if not goal_feasible:
            warnings.append(
                "目标 %s（%s/km）快于当前 5K 能力区间 %s；前 2km 按 %s 起，最后 1km 再看。"
                % (
                    format_time(goal_sec),
                    _pace(goal_pace),
                    _pace_range(ability_fast, ability_slow),
                    _pace(ability_fast),
                )
            )
        if goal_feasible:
            fast = max(ability_fast, int(round(goal_pace)) - 2)
            slow = max(ability_slow, int(round(goal_pace)) + 4)
        else:
            fast, slow = ability_fast, ability_slow
    else:
        fast, slow = ability_fast, ability_slow
        warnings.append(
            "未指定目标：按 2027 目标 21:00–21:30 的配速模板生成；当前 5K 能力约 22:10–22:30，"
            "近期比赛请用 --goal 指定实际目标。"
        )

    seg0_fast = fast + 7
    seg0_slow = slow + 4
    first_cap = max(int(round(g.five_k_first_km_cap_sec + delta)), seg0_slow)
    seg0_slow = first_cap
    seg1_fast = max(fast, seg0_fast - 8)
    seg1_slow = max(seg1_fast + 2, slow - 4)
    seg2_fast = max(seg1_fast - 4, 230)
    seg2_slow = max(seg2_fast + 2, seg1_fast)
    segments = [
        _segment("0–1km", seg0_fast, seg0_slow, g.five_k_first_half_hr_cap - 2, "第一公里压住，不要冲"),
        _segment("1–4km", seg1_fast, seg1_slow, g.five_k_first_half_hr_cap + 2, "稳住节奏"),
        _segment(
            "4–5km",
            seg2_fast,
            seg2_slow,
            g.five_k_max_hr,
            "最后一公里放开；最高 %d" % g.five_k_max_hr,
        ),
    ]

    if temp_c >= 25.0:
        warnings.append("25°C 以上：5K 也要把第一公里放到 4:30 以外，前 2km 不追目标。")

    return {
        "distance": "5k",
        "distance_km": FIVE_K_KM,
        "temp_c": float(temp_c),
        "pace_fast_sec": fast,
        "pace_slow_sec": slow,
        "pace_label": _pace_range(fast, slow),
        "first_km_cap_sec": first_cap,
        "first_km_cap_label": _pace(first_cap),
        "segments": segments,
        "hr_cap": g.five_k_first_half_hr_cap,
        "first_half_hr_cap": g.five_k_first_half_hr_cap,
        "max_hr": g.five_k_max_hr,
        "lthr": g.lthr,
        "heat_delta_sec": round(delta, 1),
        "heat_note": "5K 可以到 %d，但前 1km 仍然要慢；HR 上限不变。" % g.five_k_max_hr,
        "goal_sec": goal_sec,
        "goal_pace_sec": round(goal_pace, 1) if goal_pace else None,
        "goal_feasible": goal_feasible,
        "fueling": _five_k_fueling(),
        "abort_rules": _five_k_abort_rules(g),
        "warnings": warnings,
    }


# ---------------------------------------------------------------------- dispatch
def race_plan(
    distance: str = "half",
    temp_c: float = 22.0,
    goal_sec: Optional[int] = None,
    guardrails: Optional[Guardrails] = None,
    pb_half_sec: Optional[float] = None,
) -> Dict[str, Any]:
    key = (distance or "half").lower()
    if key in ("half", "hm", "21k", "半马"):
        return half_race_plan(temp_c, goal_sec, guardrails, pb_half_sec)
    if key in ("10k", "10km", "十公里"):
        return ten_k_race_plan(temp_c, goal_sec, guardrails)
    if key in ("5k", "5km", "五公里"):
        return five_k_race_plan(temp_c, goal_sec, guardrails)
    raise ValueError("unknown race distance: %s" % distance)


# ------------------------------------------------------- goal feasibility (P1)
DISTANCE_KM = {"5k": FIVE_K_KM, "10k": TEN_K_KM, "half": HALF_KM}


def _normalize_key(distance: str) -> str:
    key = (distance or "").lower()
    if key in ("half", "hm", "21k", "半马"):
        return "half"
    if key in ("10k", "10km", "十公里"):
        return "10k"
    if key in ("5k", "5km", "五公里"):
        return "5k"
    raise ValueError("unknown race distance: %s" % distance)


def required_10k_for_half(
    half_goal_sec: float,
    endurance_gap_sec: float,
    exponent: float = 1.06,
) -> float:
    """10K time that Riegel-turns into ``half_goal_sec`` after the gap.

    The gap is the part of a half marathon a 10K time does not buy: this
    athlete's 10K 45:20 projected 1:40:01 while the half actually ran 1:45:42,
    so 3:41 is subtracted before the conversion.  Ignoring it is how a
    43:03 "equivalent" turns into a 1:36-1:37 race day.
    """
    if half_goal_sec <= 0:
        raise ValueError("goal must be positive")
    if endurance_gap_sec < 0:
        raise ValueError("endurance gap must not be negative")
    net = float(half_goal_sec) - float(endurance_gap_sec)
    if net <= 0:
        raise ValueError("endurance gap cannot exceed the goal")
    return riegel_equivalent(net, HALF_KM, TEN_K_KM, exponent)


def assess_race_goal(
    goal_sec: float,
    distance: str,
    race_date: _dt.date,
    today: _dt.date,
    current_pb: Optional[Dict[str, Any]],
    guardrails: Optional[Guardrails] = None,
    exponent: float = 1.06,
) -> Dict[str, Any]:
    """Judge a dated race target against measured ability and measured progress.

    Three numbers decide it, not optimism:

    * **gap** — how much faster the goal is than the current PB, normalised to
      a 10K equivalent so 5K/10K/half targets are comparable;
    * **time** — weeks left until the race;
    * **rate** — the athlete's own historical improvement, 3.7 s/week.

    ``ratio = required_s_per_week / historical_s_per_week``.  Under 1.5x is
    realistic, 1.5-3x is a stretch that needs a checkpoint, above 3x is not a
    plan.  A half marathon goal is first converted through the endurance gap,
    because 10K speed alone never produced a 1:35 in this athlete's data.
    """
    g = guardrails or Guardrails()
    key = _normalize_key(distance)
    km = DISTANCE_KM[key]
    if goal_sec <= 0:
        raise ValueError("goal must be positive")
    weeks = (race_date - today).days / 7.0
    if weeks <= 0:
        raise ValueError("race date must be in the future")

    result = {
        "distance": key,
        "race_date": race_date.isoformat(),
        "today": today.isoformat(),
        "weeks": round(weeks, 1),
        "goal_sec": float(goal_sec),
        "goal_label": format_time(goal_sec),
        "goal_pace_sec": round(goal_sec / km, 1),
        "current_pb": None,
        "gap_sec": None,
        "required_s_per_week": None,
        "historical_s_per_week": round(float(g.historical_progress_sec_per_week), 2),
        "ratio": None,
        "verdict": "unknown",
        "endurance_gap_sec": 0,
        "required_10k_sec": None,
        "required_10k_label": None,
        "notes": [],
    }

    if key == "half":
        result["endurance_gap_sec"] = int(g.half_endurance_gap_sec)
        required_10k = required_10k_for_half(goal_sec, g.half_endurance_gap_sec, exponent)
        result["required_10k_sec"] = round(required_10k, 1)
        result["required_10k_label"] = format_time(required_10k)
        result["notes"].append(
            "半马目标先减掉 %.0f 秒耐力缺口（%.0f 秒），再折 10K：需要 10K %s。"
            % (g.half_endurance_gap_sec, g.half_endurance_gap_sec, format_time(required_10k))
        )
    else:
        result["required_10k_sec"] = round(
            riegel_equivalent(goal_sec, km, TEN_K_KM, exponent), 1
        )
        result["required_10k_label"] = format_time(result["required_10k_sec"])

    if not current_pb or not current_pb.get("duration_sec"):
        result["verdict"] = "unknown"
        result["notes"].append("没有可用的当前 PB，无法判定目标是否可达。")
        return result

    pb_sec = float(current_pb["duration_sec"])
    pb_km = float(current_pb.get("distance_km") or km)
    pb_as_10k = riegel_equivalent(pb_sec, pb_km, TEN_K_KM, exponent)
    result["current_pb"] = {
        "time_label": format_time(pb_sec),
        "date": current_pb.get("date"),
        "as_10k_label": format_time(pb_as_10k),
    }

    # This athlete's projected race-day time: PB carried to the race distance,
    # with the endurance gap added when a half is projected from a shorter PB.
    predicted = riegel_equivalent(pb_sec, pb_km, km, exponent)
    same_distance = abs(pb_km - km) / km < 0.05
    if key == "half" and not same_distance:
        predicted += float(g.half_endurance_gap_sec)
    result["predicted_sec"] = round(predicted, 1)
    result["predicted_label"] = format_time(predicted)

    # The gap is measured in 10K-equivalent seconds, because that is the scale
    # the historical 3.7 s/week was measured on.  Mixing scales is how a
    # 3.3x jump gets reported as 1.4x.
    gap = pb_as_10k - float(result["required_10k_sec"])
    result["gap_sec"] = round(gap, 1)
    required_rate = gap / weeks
    result["required_s_per_week"] = round(required_rate, 1)
    ratio = required_rate / float(g.historical_progress_sec_per_week) if gap > 0 else 0.0
    result["ratio"] = round(ratio, 2)

    if gap <= 0:
        result["verdict"] = "achievable"
        result["notes"].append(
            "按当前 PB 推算 %s，目标 %s 已被覆盖，按比赛执行卡跑即可。"
            % (result["predicted_label"], result["goal_label"])
        )
    elif ratio <= g.race_stretch_ratio:
        result["verdict"] = "achievable"
        result["notes"].append(
            "需要 %.1f 秒/周，是历史 %.1f 秒/周的 %.2fx，在可达范围内。"
            % (required_rate, g.historical_progress_sec_per_week, ratio)
        )
    elif ratio <= g.race_unrealistic_ratio:
        result["verdict"] = "stretch"
        result["notes"].append(
            "需要 %.1f 秒/周，是历史 %.1f 秒/周的 %.2fx：必须设中间检查点，"
            "检查点不过就按可达目标跑，不硬冲。"
            % (required_rate, g.historical_progress_sec_per_week, ratio)
        )
    else:
        result["verdict"] = "unrealistic"
        result["notes"].append(
            "需要 %.1f 秒/周，是历史 %.1f 秒/周的 %.2fx：不是训练强度问题，是时间不够。"
            % (required_rate, g.historical_progress_sec_per_week, ratio)
        )
    return result

