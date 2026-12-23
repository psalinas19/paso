"""Typical developments of Métodos Numéricos and Dinámica.

Same two promises as test_career_developments, which runs them: nothing in
CORRECT may be marked wrong, and the one mistake in each of WRONG is caught.
Four of the correct ones were marked wrong when these subjects were added.
"""

from app.schemas import StepKind as K
from app.schemas import StepRelation as R
from tests.conftest import mkstep

E, N, X, S, O = K.EQUATION, K.NUMERIC_ITERATION, K.EXPRESSION, K.SYSTEM, K.ODE  # noqa: E741


def st(step_id, text, kind, relation, parents=()):
    return mkstep(step_id, text, kind, relation, tuple(parents))


CORRECT = {
    "m newton": (
        "metodos",
        [
            st("s1", "Eq(f(x), x**3 - x - 2)", E, R.GIVEN),
            st("s2", "Eq(Derivative(f(x), x), 3*x**2 - 1)", E, R.EQUIVALENT, ["s1"]),
            st("s3", "Eq(x_0, 1.5)", N, R.GIVEN),
            st(
                "s4",
                "[Eq(x_1, 1.5 - (-0.125)/5.75), Eq(x_1, 1.5217)]",
                N,
                R.SUBSTITUTION,
                ["s2", "s3"],
            ),
            st("s5", "Eq(x_2, 1.5214)", N, R.SUBSTITUTION, ["s4"]),
        ],
    ),
    "m biseccion": (
        "metodos",
        [
            st("s1", "Eq(f(x), x**2 - 3)", E, R.GIVEN),
            st("s2", "[Eq(a, 1), Eq(b, 2)]", S, R.GIVEN),
            st("s3", "Eq(c, (1 + 2)/2)", N, R.SUBSTITUTION, ["s2"]),
            st("s4", "Eq(c, 1.5)", N, R.EQUIVALENT, ["s3"]),
            st("s5", "Eq(f(1.5), -0.75)", E, R.SUBSTITUTION, ["s1", "s4"]),
            st("s6", "Eq(a, 1.5)", N, R.SUBSTITUTION, ["s5"]),
            st("s7", "Eq(c, 1.75)", N, R.SUBSTITUTION, ["s6"]),
        ],
    ),
    "m punto fijo": (
        "metodos",
        [
            st("s1", "Eq(x**2 - 2*x - 3, 0)", E, R.GIVEN),
            st("s2", "Eq(x, sqrt(2*x + 3))", E, R.EQUIVALENT, ["s1"]),
            st("s3", "Eq(x_0, 4)", N, R.GIVEN),
            st("s4", "Eq(x_1, 3.317)", N, R.SUBSTITUTION, ["s2", "s3"]),
            st("s5", "Eq(x_2, 3.104)", N, R.SUBSTITUTION, ["s4"]),
        ],
    ),
    "m trapecio": (
        "metodos",
        [
            st("s1", "Integral(x**2, (x, 0, 2))", X, R.GIVEN),
            st("s2", "Eq(h, (2 - 0)/4)", E, R.SUBSTITUTION, ["s1"]),
            st("s3", "Eq(h, 0.5)", E, R.EQUIVALENT, ["s2"]),
            st("s4", "Eq(I_T, 0.5/2*(0 + 2*(0.25 + 1 + 2.25) + 4))", N, R.SUBSTITUTION, ["s3"]),
            st("s5", "Eq(I_T, 2.75)", N, R.RESULT, ["s4"]),
        ],
    ),
    "m trapecio como expr": (
        "metodos",
        [
            st("s1", "Integral(x**2, (x, 0, 2))", X, R.GIVEN),
            st("s4", "0.5/2*(0 + 2*(0.25 + 1 + 2.25) + 4)", X, R.EQUIVALENT, ["s1"]),
            st("s5", "2.75", X, R.RESULT, ["s4"]),
        ],
    ),
    "m euler": (
        "metodos",
        [
            st("s1", "Eq(Derivative(y(x), x), x + y(x))", O, R.GIVEN),
            st("s2", "Eq(y(0), 1)", E, R.GIVEN),
            st("s3", "Eq(h, 0.1)", E, R.GIVEN),
            st("s4", "Eq(y_1, 1 + 0.1*(0 + 1))", N, R.SUBSTITUTION, ["s1", "s2", "s3"]),
            st("s5", "Eq(y_1, 1.1)", N, R.EQUIVALENT, ["s4"]),
            st("s6", "Eq(y_2, 1.22)", N, R.SUBSTITUTION, ["s5"]),
        ],
    ),
    "m jacobi": (
        "metodos",
        [
            st("s1", "[Eq(4*x + y, 9), Eq(x + 3*y, 5)]", S, R.GIVEN),
            st("s2", "[Eq(x, (9 - y)/4), Eq(y, (5 - x)/3)]", S, R.EQUIVALENT, ["s1"]),
            st("s3", "[Eq(x_1, 2.25), Eq(y_1, 1.667)]", N, R.SUBSTITUTION, ["s2"]),
        ],
    ),
    "m error": (
        "metodos",
        [
            st("s1", "Eq(x_1, 1.5)", N, R.GIVEN),
            st("s2", "Eq(x_2, 1.4167)", N, R.GIVEN),
            st("s3", "Eq(e_a, Abs((1.4167 - 1.5)/1.4167))", N, R.SUBSTITUTION, ["s1", "s2"]),
            st("s4", "Eq(e_a, 0.0588)", N, R.EQUIVALENT, ["s3"]),
        ],
    ),
    "m error pct": (
        "metodos",
        [
            st("s3", "Eq(e_a, Abs((1.4167 - 1.5)/1.4167)*100)", N, R.ASSERTION),
            st("s4", "Eq(e_a, 5.88)", N, R.EQUIVALENT, ["s3"]),
        ],
    ),
    "d plano inclinado": (
        "dinamica",
        [
            st("s1", "[Eq(m, 10), Eq(g, 9.81), Eq(mu_k, 0.2)]", S, R.GIVEN),
            st("s2", "Eq(N - m*g*cos(pi/6), 0)", E, R.ASSERTION),
            st("s3", "Eq(N, 84.96)", E, R.SUBSTITUTION, ["s1", "s2"]),
            st("s4", "Eq(m*g*sin(pi/6) - mu_k*N, m*a)", E, R.ASSERTION),
            st("s5", "Eq(49.05 - 16.99, 10*a)", E, R.SUBSTITUTION, ["s1", "s3", "s4"]),
            st("s6", "Eq(a, 3.206)", E, R.RESULT, ["s5"]),
        ],
    ),
    "d cinematica": (
        "dinamica",
        [
            st("s1", "[Eq(v_0, 20), Eq(a, -4)]", S, R.GIVEN),
            st("s2", "Eq(v**2, v_0**2 + 2*a*s)", E, R.ASSERTION),
            st("s3", "Eq(0, 20**2 + 2*(-4)*s)", E, R.SUBSTITUTION, ["s1", "s2"]),
            st("s4", "Eq(s, 50)", E, R.RESULT, ["s3"]),
        ],
    ),
    "d integrar a(t)": (
        "dinamica",
        [
            st("s1", "Eq(a, 6*t - 4)", E, R.GIVEN),
            st("s2", "Eq(v, Integral(6*t - 4, t))", E, R.SUBSTITUTION, ["s1"]),
            st("s3", "Eq(v, 3*t**2 - 4*t + C1)", E, R.EQUIVALENT, ["s2"]),
            st("s4", "Eq(v, 3*t**2 - 4*t + 2)", E, R.SPECIALIZATION, ["s3"]),
            st("s5", "Eq(s, t**3 - 2*t**2 + 2*t)", E, R.SUBSTITUTION, ["s4"]),
        ],
    ),
    "d energia": (
        "dinamica",
        [
            st("s1", "[Eq(m, 2), Eq(h, 5), Eq(g, 9.81)]", S, R.GIVEN),
            st("s2", "Eq(m*g*h, m*v**2/2)", E, R.ASSERTION),
            st("s3", "Eq(v, sqrt(2*g*h))", E, R.EQUIVALENT, ["s2"]),
            st("s4", "Eq(v, 9.905)", E, R.SUBSTITUTION, ["s1", "s3"]),
        ],
    ),
    "d tension": (
        "dinamica",
        [
            st("s1", "[Eq(T - 5*9.81, 5*a), Eq(8*9.81 - T, 8*a)]", S, R.ASSERTION),
            st("s2", "Eq(3*9.81, 13*a)", E, R.EQUIVALENT, ["s1"]),
            st("s3", "Eq(a, 2.264)", E, R.EQUIVALENT, ["s2"]),
            st("s4", "Eq(T, 60.37)", E, R.SUBSTITUTION, ["s1", "s3"]),
        ],
    ),
    "d choque": (
        "dinamica",
        [
            st("s1", "Eq(2*3 + 1*0, 2*v_A + 1*v_B)", E, R.ASSERTION),
            st("s2", "Eq((v_B - v_A)/(3 - 0), 0.5)", E, R.ASSERTION),
            st("s3", "[Eq(v_A, 1.5), Eq(v_B, 3)]", S, R.RESULT, ["s1", "s2"]),
        ],
    ),
    "d vibracion": (
        "dinamica",
        [
            st("s1", "Eq(2*Derivative(x(t), t, 2) + 8*x(t), 0)", O, R.GIVEN),
            st("s2", "Eq(omega_n, sqrt(8/2))", E, R.SUBSTITUTION, ["s1"]),
            st("s3", "Eq(omega_n, 2)", E, R.EQUIVALENT, ["s2"]),
            st("s4", "Eq(x(t), A*cos(2*t) + B*sin(2*t))", O, R.RESULT, ["s1"]),
        ],
    ),
    "d parabolico": (
        "dinamica",
        [
            st("s1", "Eq(y, 0 + 20*sin(pi/6)*t - 9.81*t**2/2)", E, R.ASSERTION),
            st("s2", "Eq(0, 10*t - 4.905*t**2)", E, R.SUBSTITUTION, ["s1"]),
            st("s3", "Eq(t, 2.039)", E, R.EQUIVALENT, ["s2"]),
            st("s4", "Eq(x, 20*cos(pi/6)*2.039)", E, R.SUBSTITUTION, ["s3"]),
            st("s5", "Eq(x, 35.31)", E, R.EQUIVALENT, ["s4"]),
        ],
    ),
    "ed nombre para una integral": (
        "ed",
        [
            st("s1", "Eq(v, 6*t - 4)", E, R.GIVEN),
            st("s2", "Eq(x, Integral(6*t - 4, t))", E, R.SUBSTITUTION, ["s1"]),
            st("s3", "Eq(x, 3*t**2 - 4*t + C1)", E, R.EQUIVALENT, ["s2"]),
        ],
    ),
    "d impulso": (
        "dinamica",
        [
            st("s1", "Eq(F, 6*t)", E, R.GIVEN),
            st("s2", "Eq(m*v, Integral(6*t, (t, 0, 2)))", E, R.ASSERTION),
            st("s3", "Eq(m*v, 12)", E, R.EQUIVALENT, ["s2"]),
        ],
    ),
}


WRONG = {
    "m newton cuenta": (
        "metodos",
        [
            st("s3", "Eq(x_0, 1.5)", N, R.GIVEN),
            st("s4", "[Eq(x_1, 1.5 - (-0.125)/5.75), Eq(x_1, 1.4783)]", N, R.SUBSTITUTION, ["s3"]),
        ],
        "s4",
    ),
    "m derivada": (
        "metodos",
        [
            st("s1", "Eq(f(x), x**3 - x - 2)", E, R.GIVEN),
            st("s2", "Eq(Derivative(f(x), x), 3*x**2 + 1)", E, R.EQUIVALENT, ["s1"]),
        ],
        "s2",
    ),
    "m jacobi despeje": (
        "metodos",
        [
            st("s1", "[Eq(4*x + y, 9), Eq(x + 3*y, 5)]", S, R.GIVEN),
            st("s2", "[Eq(x, (9 + y)/4), Eq(y, (5 - x)/3)]", S, R.EQUIVALENT, ["s1"]),
        ],
        "s2",
    ),
    "d algebra": (
        "dinamica",
        [
            st("s3", "Eq(0, 20**2 + 2*(-4)*s)", E, R.ASSERTION),
            st("s4", "Eq(s, 100)", E, R.RESULT, ["s3"]),
        ],
        "s4",
    ),
    "d tension": (
        "dinamica",
        [
            st("s1", "[Eq(T - 5*9.81, 5*a), Eq(8*9.81 - T, 8*a)]", S, R.ASSERTION),
            st("s2", "Eq(3*9.81, 3*a)", E, R.EQUIVALENT, ["s1"]),
        ],
        "s2",
    ),
    "d vibracion": (
        "dinamica",
        [
            st("s1", "Eq(2*Derivative(x(t), t, 2) + 8*x(t), 0)", O, R.GIVEN),
            st("s4", "Eq(x(t), A*cos(4*t) + B*sin(4*t))", O, R.RESULT, ["s1"]),
        ],
        "s4",
    ),
    "m trapecio": (
        "metodos",
        [
            st("s4", "Eq(I_T, 0.5/2*(0 + 2*(0.25 + 1 + 2.25) + 4))", E, R.ASSERTION),
            st("s5", "Eq(I_T, 3.75)", E, R.RESULT, ["s4"]),
        ],
        "s5",
    ),
    "ed integral mal": (
        "ed",
        [st("s1", "Eq(Integral(x**2, (x, 0, 2)), 2.75)", E, R.ASSERTION)],
        "s1",
    ),
    "ed antiderivada mal": (
        "ed",
        [st("s1", "Eq(Integral(1/x, x), 2*log(x) + C1)", E, R.ASSERTION)],
        "s1",
    ),
}
