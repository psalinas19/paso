"""Plain expressions: simplify(a - b) == 0, then numeric sampling (SPEC 6.3).

Derivatives and integrals are handled here rather than as their own kind: they
are operations inside an expression, detected from the tree (ADR 0003). An
unevaluated Derivative/Integral is evaluated with .doit() before comparing, so
"d/dx(x^2)" and "2x" compare equal while "d/dx(x^2)" and "3x" do not.
"""

from __future__ import annotations

from typing import Any

import sympy

from app.schemas import StepKind
from app.subjects.loader import SubjectConfig
from app.verification.equivalence import (
    Judgement,
    Outcome,
    as_difference,
    expr_equivalence,
)
from app.verification.registry import register
from app.verification.strategies.base import KindStrategy


def _evaluate_transform(node: Any) -> Any:
    """Carry out one Laplace transform or inverse transform, if SymPy can."""
    try:
        done = node.doit(noconds=True)
    except Exception:  # noqa: BLE001 - one it cannot do stays as it is
        return node
    if isinstance(node, sympy.InverseLaplaceTransform) and isinstance(done, sympy.Basic):
        # SymPy writes f(t)*Heaviside(t); on paper the step function is implied
        # for t > 0 and nobody writes it. A shifted Heaviside(t - a) is kept.
        done = done.subs(sympy.Heaviside(node.args[2]), 1)
    return done


def evaluate_operations(expr: Any) -> Any:
    """Carry out any written-but-unevaluated derivative, integral or transform."""
    if not isinstance(expr, sympy.Basic):
        return expr
    transforms = (sympy.LaplaceTransform, sympy.InverseLaplaceTransform)
    if expr.atoms(*transforms):
        expr = expr.replace(lambda node: isinstance(node, transforms), _evaluate_transform)
    if expr.atoms(sympy.Derivative) or expr.atoms(sympy.Integral):
        try:
            return expr.doit()
        except Exception:  # noqa: BLE001 - an integral SymPy cannot do stays as it is
            return expr
    return expr


def indefinite_integral_vars(expr: Any) -> set[Any]:
    """Variables integrated over without limits. SymPy writes an indefinite
    limit as a 1-tuple `(x,)` and a definite one as `(x, a, b)`."""
    if not isinstance(expr, sympy.Basic):
        return set()
    return {
        limit[0]
        for integral in expr.atoms(sympy.Integral)
        for limit in integral.limits
        if len(limit) == 1
    }


def integration_constant_judgement(parent: Any, current: Any) -> Judgement | None:
    """Handle the step right after an indefinite integral.

    `Integral(2*x, x).doit()` is `x**2`, with no constant, so comparing it
    against the student's correct `x**2 + C1` naively reports a difference of
    C1 and marks a right answer wrong. That is the false cross ADR 0004 forbids.

    Turning it around makes the check useful: after an indefinite integral the
    result *must* gain a constant, so a difference of exactly zero is the
    missing-constant error from SPEC 6.3.

    Returns None when this rule has nothing to say, so normal comparison runs.
    """
    integrated_over = indefinite_integral_vars(parent)
    if not integrated_over or not isinstance(current, sympy.Basic):
        return None
    if indefinite_integral_vars(current):
        # Still carrying an indefinite integral (the middle of an integration
        # by parts): its constant is inside that integral, not missing.
        return None

    try:
        evaluated = parent.doit()
    except Exception:  # noqa: BLE001
        return None
    if evaluated.atoms(sympy.Integral):
        return None  # SymPy could not solve it; not our call to make

    try:
        # On paper the antiderivative of 1/y is ln|y|; SymPy gives log(y). The
        # bars are not a difference worth a cross.
        without_bars = (as_difference(current) - as_difference(evaluated)).replace(
            sympy.Abs, lambda inner: inner
        )
        delta = sympy.simplify(without_bars)
    except Exception:  # noqa: BLE001
        return None

    if delta == 0:
        return Judgement(
            Outcome.DIFFERENT,
            "integration-constant",
            "la integral es indefinida, así que falta la constante de integración.",
        )

    introduced = delta.free_symbols - parent.free_symbols
    all_new = bool(delta.free_symbols) and delta.free_symbols == introduced
    if all_new and not (introduced & integrated_over):
        name = ", ".join(sorted(s.name for s in introduced))
        return Judgement(
            Outcome.EQUIVALENT,
            "integration-constant",
            f"coincide, con la constante de integración {name}.",
        )

    if _wrong_antiderivative(parent, current, evaluated, delta, introduced, integrated_over):
        return Judgement(
            Outcome.DIFFERENT,
            "integration-constant",
            "al derivar este renglón no se recupera lo que se estaba integrando.",
        )
    return None


def _wrong_antiderivative(
    parent: Any, current: Any, evaluated: Any, delta: Any, introduced: Any, integrated_over: Any
) -> bool:
    """`x*exp(x) + exp(x) + C` after `x*exp(x) - Integral(exp(x), x)`.

    What is left over depends on the variable, so no constant makes up for it.
    Compared by their derivatives: two antiderivatives can look nothing alike
    and differ in a number. Only when all that the line brings in is the
    constant, added and nothing else.
    """
    if isinstance(parent, sympy.Equality) or isinstance(current, sympy.Equality):
        return False
    if not introduced or len(integrated_over) != 1 or evaluated.has(sympy.Piecewise):
        return False
    if any(not sympy.diff(delta, name).is_number for name in introduced):
        return False
    slope = sympy.diff(delta, *integrated_over)
    if slope.free_symbols - parent.free_symbols:
        return False
    return expr_equivalence(slope, sympy.Integer(0), None).outcome is Outcome.DIFFERENT


class ExpressionStrategy(KindStrategy):
    name = "expression"
    priority = 50
    kinds = frozenset({StepKind.EXPRESSION})

    def compare(self, parent: Any, current: Any, subject: SubjectConfig) -> Judgement:
        # Must run first: evaluating the integral below would otherwise report
        # the missing constant as an ordinary difference, and a correct answer
        # carrying +C1 as an error.
        constant = integration_constant_judgement(parent, current)
        if constant is not None:
            return constant

        direct = expr_equivalence(parent, current, subject)
        if direct.is_equivalent:
            return direct

        done = expr_equivalence(evaluate_operations(parent), evaluate_operations(current), subject)
        # Only upgrade the verdict: if evaluating settles it, use that; if not,
        # keep the more cautious of the two.
        if done.is_equivalent:
            return done
        return done if direct.outcome is Outcome.INCONCLUSIVE else direct


register(ExpressionStrategy())
