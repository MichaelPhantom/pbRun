"""文档与代码的一致性契约。

规则散落在 SKILL.md 与 references/*.md 里，改代码后最容易漏改文档
（2026-12-01 就发生过：恢复配速从 6:35–6:45 改成 6:50–7:00，模板还是旧值）。
这里把关键数字和冲突代码变成断言：代码是唯一事实源，文档必须跟上。
"""

import datetime as _dt
from pathlib import Path

from garmin_coach.race import five_k_race_plan
from garmin_coach.rules import Guardrails

ROOT = Path(__file__).resolve().parents[1]
SKILL = (ROOT / "SKILL.md").read_text(encoding="utf-8")
GUARDRAILS_DOC = (ROOT / "references" / "coaching-guardrails.md").read_text(encoding="utf-8")

# 所有会被写进日报的冲突代码。新增代码时必须同时更新 SKILL.md 的表格。
CONFLICT_CODES = [
    "GOAL_MISMATCH",
    "BASE_PACE_TOO_FAST",
    "LONG_RUN_TOO_FAST",
    "LONG_RUN_DISTANCE",
    "GATE_CONFLICT",
    "GATE_EVE",
    "GATE_READINESS",
    "GATE_RACE_CLASH",
    "GATE_SLEEP_CONFOUND",
    "SLEEP_ARCHITECTURE_POOR",
    "SLEEP_ARCHITECTURE_FRAGMENTED",
    "RACE_TARGET_GAP",
    "RECOVERY_RED",
    "RECOVERY_AMBER",
    "QUALITY_DENSITY",
    "GREY_ZONE_VOLUME",
    "WEEKLY_VOLUME",
    "MONTHLY_VOLUME",
    "LONG_RUN_SHARE",
    "STRENGTH_MISSING",
    "STRENGTH_SPACING",
    "WELLNESS_STALE",
    "PACE_TARGET_NOT_HR",
    "PLAN_MATERIALIZATION",
]


def pace(seconds: int) -> str:
    return "%d:%02d" % (seconds // 60, seconds % 60)


def test_skill_md_documents_current_guardrail_numbers():
    guardrails = Guardrails()
    easy = "%s–%s/km" % (
        pace(guardrails.easy_pace_fast_sec),
        pace(guardrails.easy_pace_slow_sec),
    )
    recovery = "%s–%s/km" % (
        pace(guardrails.recovery_pace_fast_sec),
        pace(guardrails.recovery_pace_slow_sec),
    )
    assert easy in SKILL
    assert recovery in SKILL

    for cap in (
        guardrails.easy_hr_cap,
        guardrails.recovery_hr_cap,
        guardrails.long_run_hr_cap,
        guardrails.threshold_hr_cap,
        guardrails.gate_test_hr_target,
    ):
        assert "≤%d" % cap in SKILL

    assert "%.1fkm/h" % guardrails.gate_test_speed_kmh in SKILL
    assert "%d 分钟" % guardrails.gate_test_duration_min in SKILL
    assert "≤%dkm" % guardrails.monthly_volume_cap_km in SKILL
    assert str(guardrails.cadence_target) in SKILL


def test_guardrails_reference_matches_code():
    guardrails = Guardrails()
    assert "%s–%s/km" % (
        pace(guardrails.recovery_pace_fast_sec),
        pace(guardrails.recovery_pace_slow_sec),
    ) in GUARDRAILS_DOC
    assert "≤%d" % guardrails.gate_test_hr_target in GUARDRAILS_DOC
    assert "%.1f km/h" % guardrails.gate_test_speed_kmh in GUARDRAILS_DOC
    # Race-derived gates must stay in sync with code.
    assert "≤%d" % guardrails.half_hr_cap in GUARDRAILS_DOC
    assert "%.1f" % guardrails.lthr in GUARDRAILS_DOC
    assert "%s–%s/km" % (
        pace(guardrails.half_pace_warm_fast_sec),
        pace(guardrails.half_pace_warm_slow_sec),
    ) in GUARDRAILS_DOC
    assert "%.0fkm/周" % guardrails.weekly_volume_cap_km in GUARDRAILS_DOC or "44–46km" in GUARDRAILS_DOC
    assert "%.0f%%" % (guardrails.long_run_share_max * 100) in GUARDRAILS_DOC
    assert "16–20km" in GUARDRAILS_DOC


def test_skill_documents_race_command_and_half_cap():
    assert "gc.py race" in SKILL
    assert "≤%d" % Guardrails().half_hr_cap in SKILL
    assert "5:05–5:10" in SKILL
    assert "gc.py equiv" in SKILL


def test_five_k_segment_table_matches_code():
    plan = five_k_race_plan(15.0, None, Guardrails())
    for segment in plan["segments"]:
        pace_label = segment["pace_label"].split("/km")[0]
        assert pace_label in SKILL, "SKILL.md 5K 分段缺少 %s" % pace_label
        assert pace_label in GUARDRAILS_DOC, "coaching-guardrails.md 5K 分段缺少 %s" % pace_label
        assert "≤%d" % segment["hr_cap"] in SKILL
        assert "≤%d" % segment["hr_cap"] in GUARDRAILS_DOC


def test_every_conflict_code_is_documented():
    for code in CONFLICT_CODES:
        assert code in SKILL, "SKILL.md 缺少冲突代码 %s" % code


def test_skill_documents_race_calendar_command():
    """A race target must be checkable, not just written in a plan file."""
    assert "gc.py goals" in SKILL
    assert "race_calendar" in SKILL
    assert "RACE_TARGET_GAP" in SKILL
    assert "GATE_RACE_CLASH" in SKILL
    assert "assess_race_goal" in SKILL


def test_endurance_gap_is_documented_where_it_is_encoded():
    """10K 45:20 -> 1:40:01 Riegel vs 1:43:42 actual: 3:41 must stay visible."""
    guardrails = Guardrails()
    assert guardrails.half_endurance_gap_sec == 221
    assert "221" in SKILL
    assert "3:41" in GUARDRAILS_DOC
    assert "3:41" in SKILL


def test_race_calendar_defaults_are_sane():
    guardrails = Guardrails()
    # The calendar is a promise, so it ships with the code instead of living
    # only in the (git-ignored) cache.  A cache wipe must not erase a race.
    assert guardrails.race_calendar, "默认比赛日历不能为空"
    for date_str, entry in guardrails.race_calendar.items():
        assert _dt.date.fromisoformat(date_str)
        assert entry["distance"] in ("half", "10k", "5k")
        assert entry["goal_sec"] > 0
        assert entry["label"]
        assert entry["condition"], "每个比赛目标都要写明前置条件"
    assert "2027-02-28" in guardrails.race_calendar
    entry = guardrails.race_calendar["2027-02-28"]
    assert entry["goal_sec"] == 6000  # 1:40:00 hard target
    assert entry["label"] == "1:40:00"
    assert "≤1:40:00" in entry["condition"]
    assert "1:35–1:39" in entry["condition"]
    assert "43:39" in entry["condition"] and "43:12" in entry["condition"] and "41:23" in entry["condition"]
    assert "1:44–1:45" not in entry["condition"]
    assert guardrails.historical_progress_sec_per_week == 3.7
    assert guardrails.race_stretch_ratio < guardrails.race_unrealistic_ratio
    assert guardrails.gate_race_buffer_days >= 7


def test_every_calendar_race_is_documented_in_the_plan():
    """`race_calendar` is the source of truth; the plan must list every race.

    Regression: 2027-02-28 was documented first and only later added to the
    calendar, so the doc and the code disagreed about what was actually
    scheduled.  Both sides are asserted here so they cannot drift again.
    """
    plan_doc = (ROOT / "references" / "training-plan.md").read_text(encoding="utf-8")
    for date_str, entry in Guardrails().race_calendar.items():
        assert date_str in plan_doc, "比赛 %s 未写进 training-plan.md" % date_str
        assert entry["label"] in plan_doc, "目标 %s 未写进 training-plan.md" % entry["label"]


def test_conditional_goal_has_an_execution_card_section():
    """Hard target <=1:40 with three checkpoint-selected cards; no old fallback."""
    plan_doc = (ROOT / "references" / "training-plan.md").read_text(encoding="utf-8")
    assert "2027-02-28 半马专项" in plan_doc
    assert "≤1:40:00" in plan_doc
    assert "1:35–1:39" in plan_doc
    # Three execution cards: hard target (default), 1:39 ideal, 1:35 stretch.
    assert "4:46 / 4:44 / 4:42" in plan_doc
    assert "4:44 / 4:42 / 4:40" in plan_doc
    assert "4:32 / 4:30 / 4:28" in plan_doc
    assert "43:39" in plan_doc and "43:12" in plan_doc and "41:23" in plan_doc
    # The old default fallback must be gone from the live plan.
    assert "1:44–1:45" not in plan_doc
    assert "4:58 / 4:56 / 4:54" not in plan_doc


def test_gate_retest_date_and_target_stay_in_sync():
    """The next clean G1 retest and the locked 2/28 target must live in code+docs."""
    guardrails = Guardrails()
    assert guardrails.gate_test_date == "2027-01-23"
    plan_doc = (ROOT / "references" / "training-plan.md").read_text(encoding="utf-8")
    ops_doc = (ROOT / "references" / "operations.md").read_text(encoding="utf-8")
    for doc in (SKILL, GUARDRAILS_DOC, plan_doc, ops_doc):
        assert guardrails.gate_test_date in doc, "缺少下一闸门日期"
    assert "2027-02-28 半马专项（硬目标 ≤1:40:00，理想 1:35–1:39）" in plan_doc
    assert "G1 #1" in plan_doc and "红灯" in plan_doc
    assert "HR22≈143.5" in plan_doc or "143.5" in plan_doc
    # Old fallback must not appear anywhere in the live contract docs.
    for doc in (SKILL, GUARDRAILS_DOC, plan_doc, ops_doc):
        assert "1:44–1:45" not in doc
        assert "5940" not in doc
    assert "2026-12-19" not in SKILL
    assert "2026-12-19" not in GUARDRAILS_DOC
    assert "2026-12-19" not in ops_doc

def test_sleep_architecture_thresholds_are_documented():
    """v2.4 second axis: the numbers in the doc must be the numbers in code."""
    guardrails = Guardrails()
    assert str(guardrails.sleep_score_green) in GUARDRAILS_DOC
    assert "%.0f%%" % guardrails.sleep_efficiency_green in GUARDRAILS_DOC
    assert "%.0f%%" % guardrails.sleep_efficiency_poor in GUARDRAILS_DOC
    assert "%dmin" % guardrails.sleep_awake_amber_min in GUARDRAILS_DOC
    assert "%.0f%%" % guardrails.sleep_rem_green_pct in GUARDRAILS_DOC
    assert "%.0f%%" % guardrails.sleep_rem_poor_pct in GUARDRAILS_DOC
    assert str(guardrails.sleep_score_poor_streak_days) in GUARDRAILS_DOC
    assert "睡眠结构" in GUARDRAILS_DOC
    assert "sleep_quality" in GUARDRAILS_DOC


def test_sleep_quality_does_not_silently_change_the_light():
    """The doc must say the second axis caps dose instead of flipping the light."""
    assert "只封顶剂量" in GUARDRAILS_DOC or "不改灯" in GUARDRAILS_DOC


def test_threshold_band_definition_is_explicit():
    """The `@176–178` band used to be read as "start at 178 and go up".

    Four real threshold sessions (11/29, 12/01, 12/09, 12/16) spent only 16%
    of work time inside the band and 40% above 180.  The ambiguity has to be
    closed in the doc, and the numbers quoted there must stay the numbers the
    diagnosis produced — otherwise the next rewrite silently reopens it.
    """
    assert "带内" in GUARDRAILS_DOC
    # The dose ladder is unchanged; only the definition of "in band" is new.
    assert "4×4min @176–178" in GUARDRAILS_DOC
    assert "封顶 182" in GUARDRAILS_DOC
    # The four-session evidence must stay visible next to the rule.
    for minutes in ("84m27s", "793s（16%）", "2032s（40%）"):
        assert minutes in GUARDRAILS_DOC, "阈值课证据缺少 %s" % minutes
    # The three pass/fail criteria.
    assert "每组末 30 秒 HR 必须 ≤178" in GUARDRAILS_DOC
    assert "60%" in GUARDRAILS_DOC


def test_diagnosis_doc_exists_and_keeps_its_verdicts():
    """The 2026-12-17 diagnosis is the evidence base for the band rule above.

    If someone deletes or rewrites it, the guardrails section loses its
    provenance and the next reader cannot tell why 178 is a ceiling.
    """
    path = ROOT / "references" / "diagnosis-2026-12-17.md"
    assert path.exists(), "深度诊断文档缺失"
    doc = path.read_text(encoding="utf-8")
    assert "539341292" in doc, "5K PR 失真的来源活动必须写明"
    assert "1.289" in doc or "29%" in doc, "GPS 失真幅度必须写明"
    assert "21:58" in doc and "22:25" in doc, "重建后的 5K 能力区间必须写明"
    assert "Z1 76%" in doc or "76%" in doc, "强度分布结论必须写明"
    assert "11m52s" in doc, "最长次阈值块必须写明"
    assert "diagnosis-2026-12-17.md" in SKILL, "SKILL.md 必须索引诊断文档"
