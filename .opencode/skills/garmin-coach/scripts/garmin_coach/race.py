"""Race execution plans derived from the athlete's own race data.

Three races anchor the rules (2025-12 → 2026-12):

  2026-03-15  half 1:43:42  4:54/km  HR 171.9  max 178  0% >=180  negative split
  2026-10-18  10k  45:51    4:35/km  HR 176.4* max 188  *wrist optical
  2026-11-01  half 1:49:32  5:09/km  HR 176.6  max 187  39% >=180  +25 s/km fade

The lesson is not "run harder": the PB half never touched 180, while the
slower half spent 39% of its time there.  The plans below therefore encode a
first-kilometre cap, a temperature-dependent pace band and a late-race HR
ceiling.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from .rules import Guardrails

HALF_KM = 21.0975
TEN_K_KM = 10.0
FIVE_K_KM = 5.0


def _pace(seconds: float) -> str:
    seconds = int(round(seconds))
    return "%d:%02d" % (seconds // 60, seconds % 60)


def _pace_range(fast: float, slow: float) -> str:
    return "%s–%s/km" % (_pace(fast), _pace(slow))


def half_pace_range(temp_c: float, guardrails: Guardrails) -> Tuple[int, int]:
    """Cool (<=15 C) and warm (>=22 C) half pace bands, linear in between.

    The 03/15 PB was 4:54/km at 12 C.  The 11/01 race ran the same 4:56 first
    half at 22 C and faded to 5:21; the warm band is therefore 5:05–5:10.
    """
    if temp_c <= 15.0:
        return guardrails.half_pace_cool_fast_sec, guardrails.half_pace_cool_slow_sec
    if temp_c >= 22.0:
        return guardrails.half_pace_warm_fast_sec, guardrails.half_pace_warm_slow_sec
    ratio = (float(temp_c) - 15.0) / 7.0
    fast = guardrails.half_pace_cool_fast_sec + ratio * (
        guardrails.half_pace_warm_fast_sec - guardrails.half_pace_cool_fast_sec
    )
    slow = guardrails.half_pace_cool_slow_sec + ratio * (
        guardrails.half_pace_warm_slow_sec - guardrails.half_pace_cool_slow_sec
    )
    return int(round(fast)), int(round(slow))


def heat_note(temp_c: float, guardrails: Guardrails) -> str:
    if temp_c >= 22.0:
        return "每 +10°C 约 +%.1f 拍；今天按 %s 起，不要用 %s。" % (
            guardrails.heat_hr_per_10c,
            _pace_range(guardrails.half_pace_warm_fast_sec, guardrails.half_pace_warm_slow_sec),
            _pace_range(guardrails.half_pace_cool_fast_sec, guardrails.half_pace_cool_slow_sec),
        )
    if temp_c <= 15.0:
        return "凉爽条件，可按 %s 跑；HR 仍以 ≤%d 封顶。" % (
            _pace_range(guardrails.half_pace_cool_fast_sec, guardrails.half_pace_cool_slow_sec),
            guardrails.half_hr_cap,
        )
    return "过渡温度：按 %s 跑，前 10km 不要追快。" % _pace_range(*half_pace_range(temp_c, guardrails))


def _segment(label: str, fast: float, slow: float, hr_cap: int, note: str = "") -> Dict[str, Any]:
    return {
        "label": label,
        "pace_fast_sec": int(round(fast)),
        "pace_slow_sec": int(round(slow)),
        "pace_label": _pace_range(fast, slow),
        "hr_cap": int(hr_cap),
        "note": note,
    }


def half_race_plan(
    temp_c: float = 22.0,
    goal_sec: Optional[int] = None,
    guardrails: Optional[Guardrails] = None,
) -> Dict[str, Any]:
    g = guardrails or Guardrails()
    fast, slow = half_pace_range(temp_c, g)
    first_cap = max(g.half_first_km_cap_sec, slow + 5)
    segments = [
        _segment("0–1km", slow, first_cap, 170, "第一公里最慢，禁止抢跑"),
        _segment("1–10km", fast, slow, 175, "按区间上限跑，HR 不超 175"),
        _segment("10–15km", fast, slow, g.half_hr_cap, "到这里才允许接近 178"),
        _segment("15–21.1km", fast - 3, slow - 3, 180, "最后 5km 才允许 180+；前半禁止 180"),
    ]
    warnings: List[str] = []
    goal_pace = None
    goal_feasible = None
    if goal_sec:
        goal_pace = goal_sec / HALF_KM
        goal_feasible = goal_pace >= fast - 2
        if not goal_feasible:
            warnings.append(
                "目标均配 %s 快于今天区间 %s；按区间跑，不要用目标配速起跑。"
                % (_pace(goal_pace), _pace_range(fast, slow))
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
        "lthr": g.lthr,
        "heat_note": heat_note(temp_c, g),
        "goal_sec": goal_sec,
        "goal_pace_sec": round(goal_pace, 1) if goal_pace else None,
        "goal_feasible": goal_feasible,
        "warnings": warnings,
    }


def ten_k_race_plan(
    temp_c: float = 22.0,
    goal_sec: Optional[int] = None,
    guardrails: Optional[Guardrails] = None,
) -> Dict[str, Any]:
    g = guardrails or Guardrails()
    goal_pace = (goal_sec / TEN_K_KM) if goal_sec else 275.0
    first_cap = max(g.ten_k_first_km_cap_sec, goal_pace + 30)
    segments = [
        _segment("0–1km", goal_pace + 20, first_cap, 172, "第一公里压住，别跟着人群冲"),
        _segment("1–5km", goal_pace + 3, goal_pace + 8, 178, "稳住，HR 不超 178"),
        _segment("5–10km", goal_pace - 3, goal_pace + 2, 182, "最后 5km 才放开；180+ 只在这里"),
    ]
    warnings: List[str] = []
    if temp_c >= 25.0:
        warnings.append("25°C 以上：10km 也要把第一公里放到 5:10 以外，前 3km 不追目标配速。")
    return {
        "distance": "10k",
        "distance_km": TEN_K_KM,
        "temp_c": float(temp_c),
        "pace_fast_sec": int(round(goal_pace - 3)),
        "pace_slow_sec": int(round(goal_pace + 8)),
        "pace_label": _pace_range(goal_pace - 3, goal_pace + 8),
        "first_km_cap_sec": first_cap,
        "first_km_cap_label": _pace(first_cap),
        "segments": segments,
        "hr_cap": 182,
        "lthr": g.lthr,
        "heat_note": "10km 比半马短，热天影响小，但第一公里仍要慢。",
        "goal_sec": goal_sec,
        "goal_pace_sec": round(goal_pace, 1),
        "goal_feasible": None,
        "warnings": warnings,
    }


def five_k_race_plan(
    temp_c: float = 22.0,
    goal_sec: Optional[int] = None,
    guardrails: Optional[Guardrails] = None,
) -> Dict[str, Any]:
    g = guardrails or Guardrails()
    goal_pace = (goal_sec / FIVE_K_KM) if goal_sec else 240.0
    segments = [
        _segment("0–1km", goal_pace + 8, goal_pace + 15, 180, "第一公里压住，不要冲"),
        _segment("1–4km", goal_pace, goal_pace + 3, 186, "稳住节奏"),
        _segment("4–5km", goal_pace - 4, goal_pace, 190, "最后一公里放开"),
    ]
    return {
        "distance": "5k",
        "distance_km": FIVE_K_KM,
        "temp_c": float(temp_c),
        "pace_fast_sec": int(round(goal_pace - 4)),
        "pace_slow_sec": int(round(goal_pace + 15)),
        "pace_label": _pace_range(goal_pace - 4, goal_pace + 15),
        "first_km_cap_sec": int(round(goal_pace + 15)),
        "first_km_cap_label": _pace(goal_pace + 15),
        "segments": segments,
        "hr_cap": 190,
        "lthr": g.lthr,
        "heat_note": "5km 可以到 190，但前 1km 仍然要慢。",
        "goal_sec": goal_sec,
        "goal_pace_sec": round(goal_pace, 1),
        "goal_feasible": None,
        "warnings": [],
    }


def race_plan(
    distance: str = "half",
    temp_c: float = 22.0,
    goal_sec: Optional[int] = None,
    guardrails: Optional[Guardrails] = None,
) -> Dict[str, Any]:
    key = (distance or "half").lower()
    if key in ("half", "hm", "21k", "半马"):
        return half_race_plan(temp_c, goal_sec, guardrails)
    if key in ("10k", "10km", "十公里"):
        return ten_k_race_plan(temp_c, goal_sec, guardrails)
    if key in ("5k", "5km", "五公里"):
        return five_k_race_plan(temp_c, goal_sec, guardrails)
    raise ValueError("unknown race distance: %s" % distance)
