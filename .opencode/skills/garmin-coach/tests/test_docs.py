"""文档与代码的一致性契约。

规则散落在 SKILL.md 与 references/*.md 里，改代码后最容易漏改文档
（2026-12-01 就发生过：恢复配速从 6:35–6:45 改成 6:50–7:00，模板还是旧值）。
这里把关键数字和冲突代码变成断言：代码是唯一事实源，文档必须跟上。
"""

from pathlib import Path

from garmin_coach.rules import Guardrails

ROOT = Path(__file__).resolve().parents[1]
SKILL = (ROOT / "SKILL.md").read_text(encoding="utf-8")
GUARDRAILS_DOC = (ROOT / "references" / "coaching-guardrails.md").read_text(encoding="utf-8")

# 所有会被写进日报的冲突代码。新增代码时必须同时更新 SKILL.md 的表格。
CONFLICT_CODES = [
    "GOAL_MISMATCH",
    "BASE_PACE_TOO_FAST",
    "LONG_RUN_TOO_FAST",
    "GATE_CONFLICT",
    "GATE_EVE",
    "RECOVERY_RED",
    "RECOVERY_AMBER",
    "QUALITY_DENSITY",
    "GREY_ZONE_VOLUME",
    "WEEKLY_VOLUME",
    "MONTHLY_VOLUME",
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


def test_every_conflict_code_is_documented():
    for code in CONFLICT_CODES:
        assert code in SKILL, "SKILL.md 缺少冲突代码 %s" % code
