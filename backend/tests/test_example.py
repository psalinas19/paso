"""The example notebook of the app: its verdicts are the verifier's, not ours.

`frontend/src/library/example.json` is what this server answers about that
exercise. The words of the tutor were written by hand; everything the panel
calls "checked with maths" comes from here. If the verifier changes its mind the
suite fails, and `UPDATE_EXAMPLE=1 pytest tests/test_example.py` writes it again.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi.testclient import TestClient

from app.api.main import create_app
from app.llm.base import ExplanationDraft, SolutionDraft
from app.schemas import Usage
from tests.conftest import mkstep
from tests.test_api import AUTH, FakeProvider, K, R, post_check, settings  # noqa: F401

FILE = Path(__file__).parents[2] / "frontend" / "src" / "library" / "example.json"


def line(step_id, sympy, relation, parents, latex):
    return mkstep(step_id, sympy, K.EQUATION, relation, parents, latex=latex)


class Tutor(FakeProvider):
    model = "ejemplo"

    def __init__(self):
        super().__init__()
        self.page = [
            line("s1", "Eq(3*(x - 2), 2*x + 5)", R.GIVEN, (), "3(x - 2) = 2x + 5"),
            line("s2", "Eq(3*x - 2, 2*x + 5)", R.EQUIVALENT, ("s1",), "3x - 2 = 2x + 5"),
            line("s3", "Eq(x, 7)", R.EQUIVALENT, ("s2",), "x = 7"),
        ]
        self.hint = ("s2", None, "Al quitar el paréntesis, ¿a cuántos términos multiplica el 3?")

    def explain(self, *_):
        return ExplanationDraft(
            overview="Es una ecuación lineal: se quita el paréntesis y se despeja $x$.",
            notes=[
                ("s2", "El 3 multiplica a todo el paréntesis: a la $x$ y también al $-2$."),
                ("s3", "Despejaste bien. El resultado sale mal porque viene del renglón anterior."),
            ],
            suspect_step_id=None,
            corrected_latex="3x - 6 = 2x + 5",
            corrected_sympy="Eq(3*x - 6, 2*x + 5)",
            next_step="Pasa el $2x$ a la izquierda y el $-6$ a la derecha.",
            takeaway="Lo que está afuera del paréntesis multiplica a cada término de adentro.",
            usage=Usage(endpoint="explain", model=self.model),
        )

    def solve(self, *_):
        steps = [
            line("r1", "Eq(3*x - 6, 2*x + 5)", R.EQUIVALENT, ("g1",), "3x - 6 = 2x + 5"),
            line("r2", "Eq(x - 6, 5)", R.EQUIVALENT, ("r1",), "x - 6 = 5"),
            line("r3", "Eq(x, 11)", R.RESULT, ("r2",), "x = 11"),
        ]
        whys = ("Se reparte el 3: $3x - 6$.", "Se resta $2x$ en ambos lados.", "Se suma 6.")
        return SolutionDraft(
            goal="Encontrar el valor de $x$ que cumple la ecuación.",
            method="Quitar el paréntesis y dejar la $x$ sola de un lado.",
            steps=steps,
            whys={step.id: why for step, why in zip(steps, whys, strict=True)},
            answer="$x = 11$",
            check="Con $x = 11$: $3(11 - 2) = 27$ y $2(11) + 5 = 27$.",
            usage=Usage(endpoint="solve", model=self.model),
        )


def test_the_example_of_the_app_says_what_the_verifier_says(settings):  # noqa: F811
    client = TestClient(create_app(settings, Tutor()))
    made = post_check(client).json()
    for level in ("hint", "level/2", "solve"):
        answer = client.post(f"/api/checks/{made['id']}/{level}", headers=AUTH)
        assert answer.status_code == 200, answer.text
    keep = ("recognition", "verification", "hint", "explanation", "solution")
    example = {name: answer.json()[name] for name in keep}
    example["recognition"].pop("image")
    for verdict in example["verification"]["steps"]:
        verdict.pop("duration_ms")
    for part in example.values():
        part.pop("prompt_version", None)
        part.pop("usage", None)

    # The lesson of the example: one mistake, and the step after it is not blamed.
    verdicts = {v["step_id"]: v["status"] for v in example["verification"]["steps"]}
    assert verdicts == {"s1": "correct", "s2": "error", "s3": "correct"}
    assert example["explanation"]["corrected"]["verified"] and example["solution"]["verified"]

    if os.environ.get("UPDATE_EXAMPLE"):
        text = json.dumps(example, ensure_ascii=False, indent=1)
        FILE.write_text(text + "\n", encoding="utf-8")
    assert json.loads(FILE.read_text(encoding="utf-8")) == example
