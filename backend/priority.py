"""Inspection priority model. The ТЗ lets teams swap the formula: change only this file.

The ТЗ writes PriorityScore = (6 - состояние) * 3 + возраст паспорта, but also says
"чем хуже состояние (5) -> тем выше приоритет" and colours 5 red (worst). The written formula
gives condition 5 the LOWEST score, so it contradicts its own rule. We implement the stated rule:

    PriorityScore = technical_condition * 3 + passport age in full years

Same range (3..15 + age) and the same thresholds; only the direction of the condition term flips.
To use the literal ТЗ formula, replace `technical_condition * 3` with `(6 - technical_condition) * 3`.
"""
from datetime import date

HIGH, MEDIUM = 12, 6  # score >= 12 -> high, 6..11 -> medium, < 6 -> low
LEVELS = {"high": "Высокий", "medium": "Средний", "low": "Низкий"}
FORMULA = "состояние × 3 + возраст паспорта (лет)"


def passport_age_years(passport_date: str, today: date | None = None) -> int:
    d, t = date.fromisoformat(passport_date), today or date.today()
    return t.year - d.year - ((t.month, t.day) < (d.month, d.day))


def priority_score(technical_condition: int, passport_date: str, today: date | None = None) -> int:
    return technical_condition * 3 + passport_age_years(passport_date, today)


def priority_level(score: int) -> str:
    return "high" if score >= HIGH else "medium" if score >= MEDIUM else "low"
