"""Equations: same solution set, or (lhs - rhs) proportional by a nonzero
factor (SPEC 6.3). Comparing them as plain expressions would be wrong, because
multiplying both sides by a constant is a legitimate move."""

from __future__ import annotations

from typing import Any

import sympy

from app.schemas import StepKind
from app.subjects.loader import SubjectConfig
from app.verification.equivalence import Judgement, Outcome, equation_equivalence
from app.verification.registry import register
from app.verification.strategies.base import KindStrategy
from app.verification.strategies.expression import (
    evaluate_operations,
    integration_constant_judgement,
)


def fixed_point_judgement(parent: Any, current: Any) -> Judgement | None:
    """`x**2 - 2*x - 3 = 0` rewritten as `x = sqrt(2*x + 3)` to iterate on it.

    The rewriting keeps only the roots of its branch, so the two equations are
    not equivalent, and it is still right as long as whatever solves the new
    one solves the old one. Returns None when the line is not of that shape or
    is a rewriting that does not hold.
    """
    if not all(isinstance(item, sympy.Equality) for item in (parent, current)):
        return None
    unknown = current.lhs
    if not (unknown.is_Symbol and current.rhs.has(unknown)):
        return None
    if parent.free_symbols != {unknown} or current.free_symbols != {unknown}:
        return None
    unsure = Judgement(
        Outcome.INCONCLUSIVE, "fixed-point", "es un despeje para iterar y no se pudo comprobar"
    )
    try:
        roots = sympy.solve(current, unknown)
        if not roots or not all(root.is_number for root in roots):
            return unsure
        gap = parent.lhs - parent.rhs
        held = [abs(complex(gap.subs(unknown, root).evalf())) < 1e-6 for root in roots]
    except Exception:  # noqa: BLE001 - one SymPy cannot solve says nothing about the student
        return unsure
    if not all(held):
        return None
    return Judgement(
        Outcome.EQUIVALENT, "fixed-point", "despeje válido para iterar: conserva la raíz buscada"
    )


class EquationStrategy(KindStrategy):
    name = "equation"
    priority = 50
    kinds = frozenset({StepKind.EQUATION})

    def compare(self, parent: Any, current: Any, subject: SubjectConfig) -> Judgement:
        # See the note in ExpressionStrategy.compare: this has to come first, or
        # "integrate both sides" followed by a correct "+ C1" reads as an error.
        constant = integration_constant_judgement(parent, current)
        if constant is not None:
            return constant

        direct = equation_equivalence(parent, current, subject)
        if direct.is_equivalent:
            return direct

        fixed_point = fixed_point_judgement(parent, current)
        if fixed_point is not None:
            return fixed_point

        done = equation_equivalence(
            evaluate_operations(parent), evaluate_operations(current), subject
        )
        if done.is_equivalent:
            return done
        return done if direct.outcome is Outcome.INCONCLUSIVE else direct


register(EquationStrategy())
