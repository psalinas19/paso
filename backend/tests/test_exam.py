"""The university exam: its answers worked out again here, and how it is graded."""

from __future__ import annotations

from math import acos, atan, atan2, cos, degrees, exp, hypot, log, log10, pi, radians, sin, sqrt

import numpy as np
import pytest
import sympy as sp

from app import exam
from app.config import Settings
from app.exam import Answer, AnswerSheet, Grader, load_problems, variables_of
from app.llm.base import ProviderError
from app.llm.usage import ModelPrice
from app.schemas import Usage

PROBLEMS = {p.id: p for p in load_problems()}


@pytest.fixture(scope="module")
def grader():
    grader = Grader()
    yield grader
    grader.close()


def bisect(f, low, high):
    for _ in range(100):
        middle = (low + high) / 2
        low, high = (middle, high) if f(middle) > 0 else (low, middle)
    return low


def turn(axis, angle):
    c, s = cos(radians(angle)), sin(radians(angle))
    i, j = [(1, 2), (2, 0), (0, 1)][axis]
    m = np.eye(3)
    m[i, i] = m[j, j] = c
    m[i, j], m[j, i] = -s, s
    return m


def worked_out() -> dict[str, dict[str, float]]:
    """Every numeric answer, from the statement and not from the key."""
    out: dict[str, dict[str, float]] = {}
    r, z = sp.symbols("r z", positive=True)
    out["volumen-esfera-cilindro"] = {
        "V": float(sp.integrate(4 * sp.pi * r * sp.sqrt(4 - r**2), (r, 1, 2)))
    }
    out["integral-impropia"] = {
        "I": float(sp.Integral(sp.log(z) / (1 + z**2) ** 2, (z, 0, sp.oo)).evalf())
    }
    out["impulso-laplace"] = {
        "y3": 5 * (exp(-2) - exp(-4)) + 0.5 - exp(-1) + 0.5 * exp(-2),
    }
    eigen = np.linalg.eigvalsh([[4, 1, 2], [1, 3, 0], [2, 0, 5]])
    out["valores-propios"] = {"mayor": eigen[-1], "menor": eigen[0]}

    # KCL at the node: 1.5 (12 - V) / 4 = V / 6 + I
    open_v = (1.5 * 12 / 4) / (1.5 / 4 + 1 / 6)
    out["thevenin-dependiente"] = {"Vth": open_v, "Rth": open_v / (1.5 * 12 / 4)}
    w = 2 * pi * 60
    x = w * 0.05 - 1 / (w * 1e-4)
    current = 120 / hypot(10, x)
    out["potencia-ca"] = {"P": current**2 * 10, "Q": current**2 * x, "fp": 10 / hypot(10, x)}
    roots = np.roots([1, 5, 7.5 - 6, 7.5])
    assert max(roots.real) == pytest.approx(0, abs=1e-9)  # on the edge...
    assert max(np.roots([1, 5, 7.6 - 6, 7.6]).real) < 0  # ...and stable above it
    out["ganancia-critica"] = {"K": 7.5, "w": max(roots.imag)}
    crossing = bisect(lambda w: 10 / (w * hypot(1, 0.1 * w) * hypot(1, 0.02 * w)) - 1, 1, 100)
    out["margen-de-fase"] = {
        "wc": crossing,
        "mf": 90 - degrees(atan(0.1 * crossing) + atan(0.02 * crossing)),
    }
    a, b = np.array([[0, 1], [-1, 0]]), np.array([[0], [1]])
    p = np.zeros((2, 2))
    for _ in range(40_000):  # Riccati, integrated until it stops moving
        p = p + 1e-3 * (a.T @ p + p @ a - p @ b @ b.T @ p + np.diag([8, 3]))
    out["lqr"] = {"k1": p[1, 0], "k2": p[1, 1]}

    reaction = (30 * 4.5 + 8 * 1.5) / 6
    at = np.linspace(0, 6, 600_001)
    moment = reaction * at - np.where(at < 3, 5 * at**2, 30 * (at - 1.5))
    moment = moment - np.where(at > 4.5, 8 * (at - 4.5), 0)
    out["viga-parcial"] = {"M": moment.max(), "x": at[moment.argmax()]}
    c = 9.81 / (0.5 * 36)
    out["cuenta-en-aro"] = {"theta": degrees(acos(c)), "w": 6 * sqrt(1 - c * c)}
    second = acos((0.6**2 + 0.3**2 - 0.5**2 - 0.4**2) / (2 * 0.5 * 0.4))
    first = atan2(0.3, 0.6) - atan2(0.4 * sin(second), 0.5 + 0.4 * cos(second))
    assert 0.5 * cos(first) + 0.4 * cos(first + second) == pytest.approx(0.6)
    out["cinematica-inversa"] = {"theta1": degrees(first), "theta2": degrees(second)}
    links, angles = [0.5, 0.4, 0.2], np.cumsum(np.radians([30, 45, -60]))
    torque = {}
    for i in range(3):
        px = sum(links[j] * cos(angles[j]) for j in range(i, 3))
        py = sum(links[j] * sin(angles[j]) for j in range(i, 3))
        torque[f"tau{i + 1}"] = px * -5 - py * 10
    out["jacobiano-torques"] = torque
    m = turn(2, 30) @ turn(1, 45) @ turn(0, 60)
    angle = acos((np.trace(m) - 1) / 2)
    out["eje-angulo"] = {"phi": degrees(angle), "ez": (m[1, 0] - m[0, 1]) / 2 / sin(angle)}
    variance = 1.0
    for _ in range(1000):
        variance = 0.81 * variance * 0.1 / (variance + 0.1) + 0.04
    out["kalman-estacionario"] = {"P": variance, "K": variance / (variance + 0.1)}

    level = 0.0
    for _ in range(200):  # dose after dose, until nothing changes
        level = level * 0.5 ** (8 / 6) + 500 / 40
    out["dosis-multiple"] = {"Cmax": level, "Cmin": level * 0.5 ** (8 / 6)}
    hours = np.linspace(0, 10, 1_000_001)
    blood = 0.8 * 400 * 1.2 / (30 * (1.2 - 0.2)) * (np.exp(-0.2 * hours) - np.exp(-1.2 * hours))
    out["via-oral"] = {"tmax": hours[blood.argmax()], "Cmax": blood.max()}
    out["acido-base"] = {
        "PaCO2": 12 / (0.03 * 10 ** (7.25 - 6.1)),
        "AG": 138 - 104 - 12 + 2.5 * (4 - 2),
        "esperada": 1.5 * 12 + 8,
    }
    once = 0.03 * 0.92 / (0.03 * 0.92 + 0.97 * 0.12)
    twice = 0.03 * 0.92**2 / (0.03 * 0.92**2 + 0.97 * 0.12**2)
    out["prueba-diagnostica"] = {"p1": once, "p2": twice}
    ions = (5 + 0.04 * 145 + 0.45 * 10) / (140 + 0.04 * 15 + 0.45 * 110)
    out["goldman"] = {"Vm": 1000 * 8.314 * 310.15 / 96485 * log(ions)}

    speed = 0.004 / (pi * 0.05**2 / 4)
    reynolds, friction = 998 * speed * 0.05 / 0.001, 0.02
    for _ in range(100):
        friction = (-2 * log10(0.045 / 50 / 3.7 + 2.51 / (reynolds * sqrt(friction)))) ** -2
    out["caida-de-presion"] = {"dp": friction * 100 / 0.05 * 998 * speed**2 / 2 / 1000}
    return out


def test_every_numeric_answer_of_the_key_is_right():
    mine = worked_out()
    for problem in PROBLEMS.values():
        for name, key in problem.answers.items():
            if "value" in key:
                assert key["value"] == pytest.approx(mine[problem.id][name], rel=2e-6), problem.id


def test_every_formula_of_the_key_satisfies_its_statement():
    x, y, t = sp.symbols("x y t", real=True)

    def key(problem: str, name: str = "z"):
        return sp.sympify(PROBLEMS[problem].answers[name]["formula"], {"x": x, "y": y, "t": t})

    sol = key("edo-resonancia", "y")
    left = sol.diff(t, 2) + 4 * sol.diff(t) + 13 * sol - sp.exp(-2 * t) * sp.sin(3 * t)
    assert sp.simplify(left) == 0 and sol.subs(t, 0) == 1 and sol.diff(t).subs(t, 0) == 0

    u = key("placa-calor", "u")
    assert sp.simplify(u.diff(x, 2) + u.diff(y, 2)) == 0
    assert [sp.simplify(u.subs(*edge)) for edge in ((x, 0), (x, 1), (y, 0))] == [0, 0, 0]
    top = sp.sin(sp.pi * x) + sp.sin(3 * sp.pi * x) / 2
    assert sp.simplify(u.subs(y, 1) - top) == 0

    z = key("elipsoide-desplazado")
    assert sp.simplify((x - 1) ** 2 / 9 + (y + 1) ** 2 / 16 + (z - 2) ** 2 / 4) == 1
    assert z.subs({x: 1, y: -1}) == 0  # the lower half
    z = key("toro")
    ring = (sp.sqrt(x**2 + y**2) - 2) ** 2 + z**2
    assert sp.simplify(ring) == sp.Rational(9, 4) and z.subs({x: 2, y: 0}) > 0
    z = key("superficie-revolucion")
    assert sp.simplify(z.subs({x: t * sp.Rational(3, 5), y: t * sp.Rational(4, 5)})) == (
        sp.exp(-(t**2)) * sp.cos(3 * sp.Abs(t))
    )
    # A point of the saddle, turned 30° counterclockwise, is on the turned one.
    c, s = sp.sqrt(3) / 2, sp.Rational(1, 2)
    turned = key("silla-girada").subs({x: c * x - s * y, y: s * x + c * y}, simultaneous=True)
    assert sp.expand(turned - (x**2 - 3 * y**2)) == 0
    w = sp.Symbol("w")
    level = x * y * w + w**3
    at = {x: 1, y: 1, w: 2}
    assert level.subs(at) == 10
    plane = 2 - sum(level.diff(v).subs(at) / level.diff(w).subs(at) * (v - 1) for v in (x, y))
    assert sp.simplify(key("plano-tangente") - plane) == 0


def test_the_key_itself_passes_and_so_does_the_same_written_otherwise(grader):
    for problem in PROBLEMS.values():
        sheet = AnswerSheet(
            work="",
            answers=[
                Answer(name=name, value=str(key.get("value", key.get("formula"))))
                for name, key in problem.answers.items()
            ],
        )
        assert grader.passes(problem, sheet), problem.id
    saddle = PROBLEMS["silla-girada"]
    other = "z = 2*sqrt(3)*x*y - 2*y**2"
    assert grader.is_right(other, saddle.answers["z"], variables_of(saddle))
    assert not grader.is_right("x**2 - 3*y**2", saddle.answers["z"], variables_of(saddle))


@pytest.mark.parametrize(
    ("said", "good"),
    [
        ("2.6457513", True),
        ("sqrt(7)", True),
        ("k2 = 2.6458", True),
        ("2.6458 rad", True),
        ("2.7", False),
        ("-2.6457513", False),
        ("2.6457*0.5", False),  # not the 2.6457 it starts with
        ("7", False),
        ("no lo sé", False),
        ("", False),
        ("().__class__", False),
    ],
)
def test_a_number_may_be_written_in_several_ways(grader, said, good):
    assert grader.is_right(said, PROBLEMS["lqr"].answers["k2"], ["x", "y"]) is good


class Student:
    def __init__(self, model):
        self.model = model

    def ask(self, prompt, instruction, image, shape, endpoint):
        problem = next(p for p in PROBLEMS.values() if p.statement == instruction)
        if self.model == "a/down":
            raise ProviderError("saturado")
        answers = [
            Answer(name=n, value=str(k.get("value", k.get("formula"))))
            for n, k in problem.answers.items()
        ]
        if self.model == "a/half" and problem.area == "Medicina":
            answers.pop()  # part of an answer is not an answer
        usage = Usage(
            endpoint=endpoint,
            model=self.model,
            input_tokens=1,
            output_tokens=1,
            cost_usd=0.001,
            latency_ms=10,
        )
        return shape(work="", answers=answers), usage


@pytest.fixture
def models(monkeypatch):
    settings = Settings(anthropic_api_key="", openrouter_api_key="k", _env_file=None)
    monkeypatch.setattr(exam, "get_settings", lambda: settings)
    monkeypatch.setattr(exam, "build_provider", lambda s, effort: Student(s.anthropic_model))
    price = ModelPrice(0.1, 0.5)
    monkeypatch.setattr(exam, "prices_of", lambda names: dict.fromkeys(names, price))
    monkeypatch.setattr("app.compare.prices_of", lambda names: dict.fromkeys(names, price))


def test_it_counts_what_each_model_got_right(models, monkeypatch):
    seen = {}
    monkeypatch.setattr(exam, "render", lambda console, results: seen.update(results))
    assert exam.main(["--yes", "--models", "a/good", "a/half", "a/down"]) == 0
    total = len(PROBLEMS)
    assert (seen["a/good"].right, seen["a/good"].tried) == (total, total)
    assert seen["a/good"].cost_usd == pytest.approx(0.001 * total)
    assert seen["a/half"].right == total - 5 and seen["a/half"].by_area["Medicina"] == [0, 5]
    assert (seen["a/down"].right, seen["a/down"].failed) == (0, total)


def test_it_asks_before_spending_and_can_only_say_the_price(models, monkeypatch, capsys):
    monkeypatch.setattr(exam, "sit", lambda *a: pytest.fail("gastó"))
    assert exam.main(["--free"]) == 0
    out = capsys.readouterr().out
    assert "claude-haiku-5-5: falta su clave" in " ".join(out.split())
    monkeypatch.setattr("builtins.input", lambda _: "n")
    assert exam.main([]) == 0
    assert "No se gastó nada" in capsys.readouterr().out
