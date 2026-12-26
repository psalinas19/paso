"""Equivalence predicates shared by the strategies (SPEC 6.3).

Every predicate returns an Outcome rather than a bool, because "I could not
decide" is a distinct and very common answer that must reach the user as a
warning and never as an error. See ADR 0004: a false error is the worst failure
this app can produce.
"""

from __future__ import annotations

import random
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

import sympy
from sympy.core.function import AppliedUndef

from app.subjects.loader import SubjectConfig

#: Points sampled when simplify() cannot decide (SPEC 6.3).
NUMERIC_SAMPLES = 10
#: Sampling range, kept away from 0 to dodge the most common poles.
SAMPLE_RANGE = (-7.0, 7.0)


class Outcome(StrEnum):
    EQUIVALENT = "equivalent"
    DIFFERENT = "different"
    INCONCLUSIVE = "inconclusive"


@dataclass(frozen=True)
class Judgement:
    outcome: Outcome
    method: str
    detail: str = ""

    @property
    def is_equivalent(self) -> bool:
        return self.outcome is Outcome.EQUIVALENT


#: Operations that may be written down without being carried out.
UNEVALUATED = (
    sympy.Derivative,
    sympy.Integral,
    sympy.LaplaceTransform,
    sympy.InverseLaplaceTransform,
)


def _is_symbolic_opaque(expr: Any) -> bool:
    """Whether numeric sampling is meaningless for this expression.

    Undefined functions (y(x)) and unevaluated derivatives, integrals and
    transforms have no numeric value, so sampling them would compare nothing.
    """
    if not isinstance(expr, sympy.Basic):
        return True
    return bool(expr.atoms(AppliedUndef) or expr.atoms(*UNEVALUATED))


def names(obj: Any) -> set[str]:
    """Every name a step talks about: its symbols and its unknown functions.

    Two steps can only be compared as "the same statement" when they talk about
    the same things. A step that brings in `r_1` or drops `C2` is using
    something the other step does not say, so a mismatch proves nothing.
    """
    if isinstance(obj, list | tuple):
        return set().union(*(names(item) for item in obj)) if obj else set()
    if not isinstance(obj, sympy.Basic):
        return set()
    return {s.name for s in obj.free_symbols} | {f.func.__name__ for f in obj.atoms(AppliedUndef)}


def _sample_numerically(diff: sympy.Basic, seed: int = 0) -> Judgement:
    """Evaluate `diff` at random points; it should be 0 everywhere."""
    symbols = sorted(diff.free_symbols, key=lambda s: s.name)
    if not symbols:
        try:
            value = complex(diff.evalf())
        except (TypeError, ValueError):
            return Judgement(Outcome.INCONCLUSIVE, "numeric", "no se pudo evaluar")
        if abs(value) < 1e-9:
            return Judgement(Outcome.EQUIVALENT, "numeric")
        return Judgement(Outcome.DIFFERENT, "numeric", f"difieren en {value:.4g}")

    rng = random.Random(seed)
    checked = 0
    for _ in range(NUMERIC_SAMPLES * 4):
        if checked >= NUMERIC_SAMPLES:
            break
        point = {s: sympy.Float(rng.uniform(*SAMPLE_RANGE)) for s in symbols}
        try:
            value = complex(diff.subs(point).evalf())
        except (TypeError, ValueError, ZeroDivisionError):
            continue
        if value != value or abs(value) == float("inf"):  # NaN or a pole
            continue
        checked += 1
        if abs(value) > 1e-6:
            pretty = ", ".join(f"{s}={float(v):.3g}" for s, v in point.items())
            return Judgement(
                Outcome.DIFFERENT,
                "numeric",
                f"difieren al evaluar en {pretty}",
            )

    if checked == 0:
        return Judgement(Outcome.INCONCLUSIVE, "numeric", "no se pudo evaluar en ningún punto")
    return Judgement(
        Outcome.EQUIVALENT,
        "numeric",
        f"coinciden en {checked} puntos evaluados",
    )


def expr_equivalence(a: Any, b: Any, subject: SubjectConfig) -> Judgement:
    """simplify(a - b) == 0, falling back to numeric sampling (SPEC 6.3)."""
    del subject  # reserved: assumptions may become subject-specific

    if not isinstance(a, sympy.Basic) or not isinstance(b, sympy.Basic):
        return Judgement(Outcome.INCONCLUSIVE, "simplify", "no son expresiones comparables")

    if a == b:
        return Judgement(Outcome.EQUIVALENT, "structural")

    try:
        diff = sympy.simplify(a - b)
    except Exception as exc:  # noqa: BLE001 - SymPy raises many things
        return Judgement(Outcome.INCONCLUSIVE, "simplify", f"simplify falló: {exc}")

    if diff == 0:
        return Judgement(Outcome.EQUIVALENT, "simplify")

    # A nonzero *number* is a definite difference; a nonzero expression may just
    # be something simplify could not fold, so that case falls through.
    if diff.is_number:
        try:
            if abs(complex(diff.evalf())) > 1e-9:
                return Judgement(Outcome.DIFFERENT, "simplify", f"la diferencia es {diff}")
        except (TypeError, ValueError):
            pass

    if _is_symbolic_opaque(diff):
        return Judgement(
            Outcome.INCONCLUSIVE,
            "simplify",
            "queda una diferencia que no se pudo reducir ni evaluar",
        )

    return _sample_numerically(diff)


def as_difference(eq: Any) -> Any:
    """Eq(l, r) -> l - r; anything else is returned unchanged."""
    if isinstance(eq, sympy.Equality):
        return eq.lhs - eq.rhs
    return eq


def _clears_denominators(before: Any, after: Any, ratio: Any) -> bool:
    """Whether two equations differ by a factor that both of them allow.

    (s + 3)/((s + 1)*(s + 2)) = A/(s + 1) + B/(s + 2) becomes
    s + 3 = A*(s + 2) + B*(s + 1): multiplied by something that is not a number
    and still the same equation, because where the factor is zero the first line
    was not defined. The other way round too, and with e**x, which is never
    zero. A factor that comes out of nowhere is not allowed: from
    x*(x - 1) = 0 to x - 1 = 0 a solution was lost.
    """
    put, taken = sympy.fraction(sympy.together(ratio))

    def poles_of(side: Any, factors: Any) -> bool:
        denominator = sympy.fraction(sympy.together(side))[1]
        return all(
            isinstance(factor, sympy.exp) or sympy.cancel(denominator / factor).is_polynomial()
            for factor, _ in sympy.factor_list(factors)[1]
        )

    return poles_of(before, taken) and poles_of(after, put)


def equation_equivalence(a: Any, b: Any, subject: SubjectConfig) -> Judgement:
    """Same solution set, or (lhs - rhs) proportional by a nonzero factor."""
    da, db = as_difference(a), as_difference(b)

    if not isinstance(da, sympy.Basic) or not isinstance(db, sympy.Basic):
        return Judgement(Outcome.INCONCLUSIVE, "equation", "no son ecuaciones comparables")

    direct = expr_equivalence(da, db, subject)
    if direct.is_equivalent:
        return Judgement(Outcome.EQUIVALENT, direct.method, direct.detail)

    # Multiplying both sides by a nonzero constant keeps the equation. This is
    # why equations cannot be compared as plain expressions.
    if db != 0:
        try:
            ratio = sympy.simplify(da / db)
            if ratio.is_number and ratio != 0 and ratio.is_finite:
                return Judgement(
                    Outcome.EQUIVALENT,
                    "proportional",
                    f"la misma ecuación multiplicada por {ratio}",
                )
            if _clears_denominators(da, db, ratio):
                return Judgement(
                    Outcome.EQUIVALENT,
                    "proportional",
                    "es la misma ecuación, multiplicada o dividida por un denominador",
                )
        except Exception:  # noqa: BLE001
            pass

    if direct.outcome is Outcome.DIFFERENT:
        return Judgement(Outcome.DIFFERENT, direct.method, direct.detail)
    return Judgement(Outcome.INCONCLUSIVE, "equation", direct.detail)


def _solved_for(difference: Any, name: Any) -> list[Any]:
    try:
        return [r for r in sympy.solve(difference, name) if isinstance(r, sympy.Expr)]
    except Exception:  # noqa: BLE001 - one SymPy cannot solve says nothing about the student
        return []


def _as_plain(parent: Any, current: Any) -> tuple[Any, Any] | None:
    """Two equations as differences in plain symbols: y(x) stands as a name."""
    if not isinstance(parent, sympy.Equality) or not isinstance(current, sympy.Equality):
        return None
    before, after = as_difference(parent), as_difference(current)
    if before.atoms(*UNEVALUATED) or after.atoms(*UNEVALUATED):
        return None
    functions = before.atoms(AppliedUndef) | after.atoms(AppliedUndef)
    plain = {f: sympy.Dummy(f.func.__name__) for f in functions}
    return before.subs(plain), after.subs(plain)


def follows(parent: Any, current: Any) -> bool:
    """Whether whatever makes `parent` true makes `current` true.

    Squaring both sides, taking a logarithm or writing tan as sin/cos give
    equations that are neither the same expression nor a multiple of it, and
    they are right: x is still the same x. So the unknown is worked out from
    the first and put into the second. Can only confirm.
    """
    both = _as_plain(parent, current)
    if both is None:
        return False
    before, after = both
    rng = random.Random(0)
    for unknown in sorted(before.free_symbols, key=lambda s: (before.count(s), s.name))[:3]:
        others = sorted(
            (before.free_symbols | after.free_symbols) - {unknown}, key=lambda s: s.name
        )
        roots = _solved_for(before, unknown)
        held = 0
        for _ in range(NUMERIC_SAMPLES if others else 1):
            # Positive: 1/x, log(x) and sqrt(x) then mean what the student meant.
            point = {s: sympy.Float(rng.uniform(0.5, 5.0)) for s in others}
            for root in roots:
                try:
                    value = complex(root.subs(point).evalf())
                    if abs(value.imag) > 1e-9:
                        continue
                    sides = after.subs(unknown, sympy.Float(value.real, 30)).subs(point)
                    gap = abs(complex(sides.evalf()))
                except (TypeError, ValueError, ZeroDivisionError):
                    continue
                if not gap <= 1e-6 * max(1.0, abs(value)):
                    return False
                held += 1
        if held >= (3 if others else 1):
            return True
    return False


def renames_constant(parent: Any, current: Any, constant: Any) -> bool:
    """Whether two equations are the same family of curves with another C.

    log(y) = x**2 + C becomes y = C*exp(x**2): the second C is e to the first,
    and everybody calls it C again. Solved for the constant, each side is a
    function whose level curves are the solutions; the families are the same
    when their gradients are parallel. y = exp(x**2) + C is another family.
    """
    both = _as_plain(parent, current)
    if both is None:
        return False
    levels = [_solved_for(side, constant) for side in both]
    if not all(levels):
        return False
    first, second = levels[0][0], levels[1][0]
    variables = sorted(first.free_symbols | second.free_symbols, key=lambda s: s.name)
    if len(variables) < 2:
        return False  # one variable alone: any two would look like the same family
    try:
        slopes = [[sympy.diff(level, v) for v in variables] for level in (first, second)]
        if any(all(sympy.simplify(d) == 0 for d in row) for row in slopes):
            return False
        minors = [
            sympy.simplify(slopes[0][i] * slopes[1][j] - slopes[0][j] * slopes[1][i])
            for i in range(len(variables))
            for j in range(i)
        ]
    except Exception:  # noqa: BLE001
        return False
    return all(m == 0 or _sample_numerically(m).is_equivalent for m in minors)


def satisfies(candidate: Any, equation: Any, subject: SubjectConfig) -> Judgement:
    """Whether substituting `candidate` into `equation` closes it.

    `candidate` is an Eq assigning a symbol or function, e.g. Eq(y(x), ...) or
    Eq(V_1, 10); `equation` is the relation it should satisfy.

    "It does not close" is only a verdict when the question made sense. Three
    cases look like a failure and are not one, and each of them used to put a
    cross on correct work:

    - `equation` is a bare expression: there is nothing to satisfy.
    - `equation` never mentions what the candidate solves for (r_1 = -1 against
      r**2 + 3*r + 2 = 0): substituting changes nothing and the "residual" is
      just the equation itself.
    - the residual still carries symbols the candidate does not have (the C1 of
      an intermediate general solution, a resistance read off a diagram): the
      page fixes their value somewhere this check cannot see.
    """
    if not isinstance(candidate, sympy.Equality) or not isinstance(equation, sympy.Equality):
        return Judgement(Outcome.INCONCLUSIVE, "substitute", "no se pudo sustituir")

    target = as_difference(equation)
    if not target.has(candidate.lhs):
        return Judgement(
            Outcome.INCONCLUSIVE,
            "substitute",
            "el paso anterior no menciona lo que este paso despeja",
        )
    try:
        substituted = target.subs(candidate.lhs, candidate.rhs)
        residual = sympy.simplify(substituted.doit())
    except Exception as exc:  # noqa: BLE001
        return Judgement(Outcome.INCONCLUSIVE, "substitute", f"la sustitución falló: {exc}")

    if residual == 0:
        return Judgement(Outcome.EQUIVALENT, "substitute", "la sustitución cierra la ecuación")

    if _is_symbolic_opaque(residual):
        return Judgement(Outcome.INCONCLUSIVE, "substitute", "quedó un residuo no reducible")

    free = set(subject.independent_vars) | names(candidate)
    loose = sorted(names(residual) - free)
    if loose:
        return Judgement(
            Outcome.INCONCLUSIVE,
            "substitute",
            f"falta saber cuánto vale {', '.join(loose)} para comprobarlo",
        )

    sampled = _sample_numerically(residual)
    return Judgement(sampled.outcome, "substitute", sampled.detail)


def specializes(parent: Any, current: Any, subject: SubjectConfig) -> Judgement:
    """Whether `current` is `parent` with its free constants pinned down.

    Applying y(0) = 3 to y = C1 e^x gives y = 3 e^x. That is not an equivalence
    -- substituting blindly leaves (3 - C1)e^x and looks like an error -- so the
    question to ask is whether some value of C1 makes the two agree (ADR 0003).
    """
    pd, cd = as_difference(parent), as_difference(current)
    if not isinstance(pd, sympy.Basic) or not isinstance(cd, sympy.Basic):
        return Judgement(Outcome.INCONCLUSIVE, "specialize", "no se pudieron comparar")

    try:
        delta = sympy.simplify(pd - cd)
    except Exception as exc:  # noqa: BLE001
        return Judgement(Outcome.INCONCLUSIVE, "specialize", f"simplify falló: {exc}")

    if delta == 0:
        return Judgement(Outcome.EQUIVALENT, "specialize", "coincide con el paso anterior")

    # The constants being fixed are what the parent has and the current lacks.
    unknowns = sorted(pd.free_symbols - cd.free_symbols, key=lambda s: s.name)
    if not unknowns:
        return Judgement(Outcome.INCONCLUSIVE, "specialize", "no hay constante que fijar")

    # Pinning a constant keeps the statement about the same thing. If the
    # variable or the unknown function itself is gone (y = C1 cos x + C2 sin x
    # followed by C1 = 1), the step is the outcome of applying a condition
    # written elsewhere, and no value of anything makes the two "agree".
    dropped = names(pd) - names(cd)
    if dropped & set(subject.independent_vars) or pd.atoms(AppliedUndef) - cd.atoms(AppliedUndef):
        return Judgement(
            Outcome.INCONCLUSIVE,
            "specialize",
            "el paso fija una constante con una condición que no se puede comprobar aquí",
        )

    try:
        solutions = sympy.solve(delta, unknowns, dict=True)
    except Exception as exc:  # noqa: BLE001
        return Judgement(Outcome.INCONCLUSIVE, "specialize", f"solve falló: {exc}")

    for solution in solutions:
        # A constant has to be constant: a "solution" that still depends on the
        # variables of the step is not a specialization, it is a different answer.
        if all(
            value.is_number or not (value.free_symbols & cd.free_symbols)
            for value in solution.values()
        ):
            fixed = ", ".join(f"{k} = {v}" for k, v in solution.items())
            return Judgement(Outcome.EQUIVALENT, "specialize", f"es el paso anterior con {fixed}")

    return Judgement(
        Outcome.DIFFERENT,
        "specialize",
        "no existe un valor de la constante que haga coincidir los dos pasos",
    )


def solution_sets_match(a: Any, b: Any, unknowns: list[sympy.Symbol]) -> Judgement:
    """Whether two systems of equations have the same solution (SPEC 6.3)."""
    try:
        sol_a = sympy.solve(a, unknowns, dict=True)
        sol_b = sympy.solve(b, unknowns, dict=True)
    except Exception as exc:  # noqa: BLE001
        return Judgement(Outcome.INCONCLUSIVE, "solve", f"solve falló: {exc}")

    if not sol_a or not sol_b:
        return Judgement(Outcome.INCONCLUSIVE, "solve", "el sistema no tuvo solución única")

    def normalise(solutions: list[dict]) -> set[frozenset[tuple[str, Any]]]:
        out = set()
        for sol in solutions:
            out.add(
                frozenset(
                    (str(k), sympy.nsimplify(sympy.simplify(v), rational=True))
                    for k, v in sol.items()
                )
            )
        return out

    try:
        if normalise(sol_a) == normalise(sol_b):
            return Judgement(Outcome.EQUIVALENT, "solve", "mismo conjunto solución")
    except Exception as exc:  # noqa: BLE001
        return Judgement(Outcome.INCONCLUSIVE, "solve", f"no se pudieron comparar: {exc}")

    return Judgement(Outcome.DIFFERENT, "solve", "distinto conjunto solución")
