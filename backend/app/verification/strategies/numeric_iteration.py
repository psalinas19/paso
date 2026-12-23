"""Numeric methods: recompute the iteration and compare within tolerance
(SPEC 6.3). Newton-Raphson, bisection, fixed point, and anything else written
as a chain of arithmetic.

Two things are checked:
  1. Internal consistency -- "x_2 = 1.5 - 0.25/3 = 1.4167" must actually come
     out to 1.4167. This is what catches a miscalculated iteration.
  2. Agreement with the previous step's formula, once earlier iterates are
     substituted in.

The tolerance is `hand_rounding` from the subject config, not machine epsilon:
the values were rounded by hand on paper, and flagging that as an error would
be a false cross.
"""

from __future__ import annotations

import re
from typing import Any

import sympy

from app.schemas import Step, StepKind, StepRelation, StepVerification
from app.subjects.loader import NumericTolerance
from app.verification.registry import VerifyContext, register
from app.verification.strategies.base import (
    KindStrategy,
    correct,
    preceding,
    unverifiable,
    wrong,
)


def _as_list(obj: Any) -> list[Any]:
    return list(obj) if isinstance(obj, list) else [obj]


def numeric_values(step: Step, ctx: VerifyContext) -> dict[Any, Any]:
    """Iterates established earlier on the page, resolved in reading order so
    that x_2 can be expressed in terms of x_1."""
    values: dict[Any, Any] = {}
    for earlier in preceding(step, ctx):
        for item in _as_list(ctx.parsed_of(earlier.id)):
            if not isinstance(item, sympy.Equality) or not item.lhs.is_Symbol:
                continue
            try:
                rhs = sympy.simplify(item.rhs.subs(values))
            except Exception:  # noqa: BLE001
                continue
            if rhs.is_number and item.lhs not in values:
                values[item.lhs] = rhs
    return values


def _is_iterate(symbol: Any) -> bool:
    """x_0, x_1, y_12: a numbered iterate has one value for good.

    `a`, `b`, `c` or a plain `x` are variables of the loop. They take a new
    value on every turn, and reading that as a contradiction marked every
    correct bisection wrong from its second row on.
    """
    return bool(symbol.is_Symbol and re.search(r"_\{?\d+\}?$", symbol.name))


def _to_float(expr: Any) -> float | None:
    try:
        value = complex(expr.evalf())
    except (TypeError, ValueError, AttributeError):
        return None
    if value != value or abs(value) == float("inf"):
        return None
    if abs(value.imag) > 1e-9:
        return None
    return value.real


def _close(a: float, b: float, tol: NumericTolerance) -> bool:
    scale = max(abs(a), abs(b), 1.0)
    return abs(a - b) <= max(tol.absolute, tol.hand_rounding * scale)


def recomputed_iterate(step: Step, ctx: VerifyContext, current: Any, values: dict) -> str | None:
    """Work out the next iterate from the function on the page, by the methods
    whose formula needs nothing else: fixed point (`x = g(x)`) and
    Newton-Raphson (from `f(x)`).

    It can only confirm. A value that matches neither may belong to another
    method (secant, a relaxed iteration), so a mismatch proves nothing and the
    caller leaves the step unverified. Returns what it matched, in Spanish.
    """
    claims = [
        (item.lhs, _to_float(item.rhs))
        for item in _as_list(current)
        if isinstance(item, sympy.Equality) and _is_iterate(item.lhs)
    ]
    if not claims or claims[-1][1] is None:
        return None
    symbol, claimed = claims[-1]
    stem, index = re.fullmatch(r"(.*)_\{?(\d+)\}?", symbol.name).groups()
    before = next(
        (
            value
            for name, value in values.items()
            if (m := re.fullmatch(r"(.*)_\{?(\d+)\}?", name.name))
            and m.group(1) == stem
            and int(m.group(2)) == int(index) - 1
        ),
        None,
    )
    if before is None:
        return None

    for earlier in preceding(step, ctx):
        for item in _as_list(ctx.parsed_of(earlier.id)):
            if not isinstance(item, sympy.Equality):
                continue
            free = item.rhs.free_symbols
            if len(free) != 1:
                continue
            x = next(iter(free))
            if x.name != stem:
                continue
            if item.lhs == x:
                method, following = "punto fijo", item.rhs
            elif item.lhs.is_Function and item.lhs.args == (x,):
                method, following = "Newton-Raphson", x - item.rhs / sympy.diff(item.rhs, x)
            else:
                continue
            value = _to_float(following.subs(x, before))
            # Much tighter than hand_rounding: near convergence every iterate is
            # within that of the one before, and "correct" has to mean something.
            if value is not None and abs(value - claimed) <= 5e-4 * max(abs(value), 1.0):
                return f"{method} desde {stem}_{int(index) - 1} da {value:.6g}: coincide."
    return None


class NumericIterationStrategy(KindStrategy):
    name = "numeric_iteration"
    priority = 40
    kinds = frozenset({StepKind.NUMERIC_ITERATION})

    def verify(self, step: Step, ctx: VerifyContext) -> StepVerification:
        current = ctx.parsed_of(step.id)
        if current is None:
            return unverifiable(
                step, self.name, ctx.parse_errors.get(step.id, "el paso no se pudo interpretar")
            )

        if step.relation is StepRelation.ASSERTION:
            return unverifiable(
                step, self.name, "Afirmación nueva: no hay iteración previa con qué compararla."
            )

        values = numeric_values(step, ctx)
        tol = ctx.subject.tolerance
        checked = 0
        stated_by_parents = {
            item.lhs
            for parent in ctx.parsed_parents(step)
            for item in _as_list(parent)
            if isinstance(item, sympy.Equality)
        }

        # 0. "x_1 = 1.5 - (-0.125)/5.75 = 1.5217", written as two equalities for
        #    the same iterate: both ends of the chain must be the same number.
        chain: dict[Any, float] = {}
        for equation in _as_list(current):
            if not isinstance(equation, sympy.Equality) or not _is_iterate(equation.lhs):
                continue
            value = _to_float(equation.rhs.subs(values))
            if value is None:
                continue
            if equation.lhs in chain:
                checked += 1
                if not _close(chain[equation.lhs], value, tol):
                    return wrong(
                        step,
                        self.name,
                        f"La cuenta no da: sale {chain[equation.lhs]:.6g}, no {value:.6g}.",
                    )
            chain.setdefault(equation.lhs, value)

        # 1. Each written equality must hold on its own terms.
        for equation in _as_list(current):
            if not isinstance(equation, sympy.Equality):
                continue
            if equation.lhs.is_Symbol and not (
                _is_iterate(equation.lhs) and equation.lhs in stated_by_parents
            ):
                continue  # gives the name a (new) value; there is nothing to contradict
            left = _to_float(equation.lhs.subs(values))
            right = _to_float(equation.rhs.subs(values))
            if left is None or right is None:
                continue
            checked += 1
            if not _close(left, right, tol):
                return wrong(
                    step,
                    self.name,
                    f"La cuenta no da: el lado izquierdo vale {left:.6g} y el derecho {right:.6g}.",
                )

        # 2. And where the previous step gave a formula for the same quantity,
        #    the two must agree. Matching on the left-hand side matters: a
        #    parent that merely states x_0 = 1 says nothing about x_1, and
        #    comparing those right-hand sides positionally invents an error.
        formulas: dict[Any, Any] = {}
        for parent in ctx.parsed_parents(step):
            for parent_eq in _as_list(parent):
                if isinstance(parent_eq, sympy.Equality):
                    formulas.setdefault(parent_eq.lhs, parent_eq.rhs)

        for current_eq in _as_list(current):
            if not isinstance(current_eq, sympy.Equality):
                continue
            formula = formulas.get(current_eq.lhs)
            if formula is None:
                continue
            if formula.is_number and current_eq.lhs.is_Symbol and not _is_iterate(current_eq.lhs):
                continue  # the value the variable had on the previous turn
            expected = _to_float(formula.subs(values))
            actual = _to_float(current_eq.rhs.subs(values))
            if expected is None or actual is None:
                continue
            checked += 1
            if not _close(expected, actual, tol):
                return wrong(
                    step,
                    self.name,
                    f"La iteración da {expected:.6g}, no {actual:.6g}.",
                )

        confirmed = recomputed_iterate(step, ctx, current, values)
        if confirmed is not None:
            return correct(step, self.name, confirmed)

        if checked == 0:
            return unverifiable(
                step,
                self.name,
                "No se pudo recalcular: faltan los valores numéricos de los pasos anteriores.",
            )

        return correct(
            step,
            self.name,
            f"La iteración se recalculó y coincide (tolerancia {tol.hand_rounding:g}).",
        )


register(NumericIterationStrategy())
