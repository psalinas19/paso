"""Which model solves university problems, and for how much? Graded by code.

    python -m app.exam --free                    # what it would cost; spends nothing
    python -m app.exam                           # the candidates, one try per problem
    python -m app.exam --models openai/gpt-6-luna claude-haiku-5-5 --times 3

The same problems, instructions and thinking for everyone, and nobody's opinion:
an answer is right if it is the number, or if its formula gives the same values
as ours after going through the notebook's own grapher (SPEC 6.10). It does not
measure handwriting: `app.compare` does, on reviews already made.
"""

from __future__ import annotations

import argparse
import math
import re
import sys
import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel, ConfigDict, Field
from rich.console import Console
from rich.markup import escape
from rich.table import Table

from app.cli_common import MissingApiKeyError, build_provider, prices_of
from app.compare import CHEAP, most_it_can_cost
from app.config import APP_DIR, PROMPTS_DIR, Settings, get_settings
from app.llm.base import PromptSpec, ProviderError
from app.llm.openrouter import is_openrouter
from app.llm.structured import StructuredProvider
from app.llm.usage import UnknownModelPriceError
from app.schemas import Step, StepKind, StepRelation, Usage
from app.subjects.loader import load_subject
from app.verification.worker import TimeoutWorker

PROBLEMS = APP_DIR / "evaluation" / "exam.yaml"
PROMPT = PROMPTS_DIR / "exam.system.md"
CANDIDATES = [
    CHEAP,
    "openai/gpt-6-luna",
    "deepseek/deepseek-v4.1-flash",
    "qwen/qwen3.8-flash",
    "z-ai/glm-5.3-flash",
    "google/gemini-3.5-flash-lite",
]
#: Statement, instructions and schema together never get near this.
INPUT_TOKENS = 1_500
TOLERANCE = 0.005
#: Where a formula is compared: inside the domain of every surface of the exam.
POINTS = [(0.31, 0.52), (-0.64, 0.45), (0.83, -0.37), (-0.52, -0.71), (0.6, 0.9)]
FUNCTIONS = {
    **{n: getattr(math, n) for n in ("sin", "cos", "tan", "asin", "acos", "atan")},
    **{n: getattr(math, n) for n in ("sinh", "cosh", "tanh", "exp", "log")},
    "abs": abs,
    "sign": lambda v: (v > 0) - (v < 0),
    "heaviside": lambda v: 1.0 if v > 0 else 0.0,
}


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(description="The name the statement gives this result.")
    value: str = Field(description="A number or a formula, and nothing else.")


class AnswerSheet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    work: str = Field(description="The development, in a few lines.")
    answers: list[Answer]


@dataclass(frozen=True)
class Problem:
    id: str
    area: str
    statement: str
    answers: dict[str, dict[str, Any]]


@dataclass
class Marks:
    right: int = 0
    tried: int = 0
    failed: int = 0
    cost_usd: float = 0.0
    latency_ms: int = 0
    by_area: dict[str, list[int]] = field(default_factory=lambda: defaultdict(lambda: [0, 0]))

    def add(self, area: str, right: bool, usage: Usage | None) -> None:
        self.tried += 1
        self.right += right
        self.by_area[area][0] += right
        self.by_area[area][1] += 1
        if usage is None:
            self.failed += 1
        else:
            self.cost_usd += usage.cost_usd
            self.latency_ms += usage.latency_ms


def load_problems(path: Path = PROBLEMS) -> list[Problem]:
    return [Problem(**item) for item in yaml.safe_load(path.read_text(encoding="utf-8"))]


def evaluate(node: dict[str, Any], at: tuple[float, ...]) -> float:
    """The value of a graph's tree at a point, as the notebook would draw it."""
    if "n" in node:
        return node["n"]
    if "v" in node:
        return at[node["v"] - 1]
    args = [evaluate(arg, at) for arg in node["args"]]
    if "f" in node:
        return FUNCTIONS[node["f"]](args[0])
    if node["op"] == "+":
        return math.fsum(args)
    if node["op"] == "*":
        return math.prod(args)
    return math.pow(args[0], args[1])


class Grader:
    """Reads formulas in a process that can be stopped: they come from a model."""

    def __init__(self) -> None:
        self._subject = load_subject("general").model_dump(mode="json")
        self._worker = TimeoutWorker(10.0)
        self._lock = threading.Lock()

    def close(self) -> None:
        self._worker.close()

    def values(self, text: str, names: list[str]) -> list[float] | None:
        """The formula at POINTS, or None if it cannot be drawn or evaluated there."""
        step = Step(
            id="s1",
            latex=text,
            sympy=text,
            kind=StepKind.EXPRESSION,
            relation=StepRelation.GIVEN,
            confidence=1.0,
        )
        with self._lock:
            plot = self._worker.plot(self._subject, [step.model_dump(mode="json")], True)
        if not plot["plottable"]:
            return None
        used = [plot["variable"], plot.get("variable2")]
        try:
            return [
                evaluate(plot["tree"], tuple(where.get(name, 0.0) for name in used))
                for where in (dict(zip(names, point, strict=False)) for point in POINTS)
            ]
        except (ValueError, OverflowError, ZeroDivisionError):
            return None

    def is_right(self, said: str, key: dict[str, Any], statement_vars: list[str]) -> bool:
        said = said.strip().strip("`$").rsplit("=", 1)[-1].strip()
        if "value" in key:
            number = re.match(r"[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?(?=$|\s*[^\d\s*/+().^-])", said)
            found = [float(number[0])] if number else self.values(said, [])
            wanted, tolerance = [key["value"]], key.get("tolerance", TOLERANCE)
            found = found and found[:1]
        else:
            found = self.values(said, statement_vars)
            wanted, tolerance = self.values(key["formula"], statement_vars), 1e-4
            assert wanted is not None, f"la clave no se puede graficar: {key['formula']}"
        if found is None:
            return False
        return all(
            math.isclose(f, w, rel_tol=tolerance, abs_tol=1e-6)
            for f, w in zip(found, wanted, strict=True)
        )

    def passes(self, problem: Problem, sheet: AnswerSheet) -> bool:
        """All or nothing, as for a student who has to turn in the whole thing."""
        said = {a.name.strip().strip("`"): a.value for a in sheet.answers}
        return all(
            name in said and self.is_right(said[name], key, variables_of(problem))
            for name, key in problem.answers.items()
        )


def variables_of(problem: Problem) -> list[str]:
    return ["t"] if "función de t" in problem.statement else ["x", "y"]


def sit(
    provider: StructuredProvider, problem: Problem, prompt: PromptSpec, grader: Grader
) -> tuple[str | None, Usage | None]:
    """One try at one problem: what went wrong, if anything did, and what it cost."""
    try:
        sheet, usage = provider.ask(prompt, problem.statement, None, AnswerSheet, "exam")
    except ProviderError as exc:
        return f"no contestó: {exc}", None
    if grader.passes(problem, sheet):
        return None, usage
    return "; ".join(f"{a.name} = {a.value}" for a in sheet.answers) or "hoja en blanco", usage


def render(console: Console, results: dict[str, Marks]) -> None:
    ranked = sorted(results.items(), key=lambda item: (-item[1].right, item[1].cost_usd))
    table = Table(header_style="bold", title="Problemas bien resueltos")
    for name in ("Modelo", "Bien", "No contestó", "USD por problema", "Segundos"):
        table.add_column(name)
    for model, m in ranked:
        n = max(1, m.tried - m.failed)
        table.add_row(
            model,
            f"{m.right} de {m.tried} ({100 * m.right / max(1, m.tried):.0f} %)",
            str(m.failed),
            f"{m.cost_usd / n:.5f}",
            f"{m.latency_ms / n / 1000:.0f}",
        )
    console.print(table)
    areas = Table(header_style="bold", title="Por área")
    areas.add_column("Área")
    for model, _ in ranked:
        areas.add_column(model.split("/")[-1], overflow="fold")
    for area in dict.fromkeys(a for m in results.values() for a in m.by_area):
        areas.add_row(area, *(f"{m.by_area[area][0]}/{m.by_area[area][1]}" for _, m in ranked))
    console.print(areas)
    console.print(
        "Una diferencia de uno o dos problemas puede ser suerte: repite con --times 3 a los que "
        "queden cerca.\nEsto no mide si leen tu letra; para eso, app.compare con los finalistas."
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="app.exam", description="Examen universitario para modelos, calificado por código."
    )
    parser.add_argument("--models", nargs="+", help="Con «/» es de OpenRouter. Hay una lista ya.")
    parser.add_argument("--times", type=int, default=1, help="Intentos por problema (1).")
    parser.add_argument("--effort", choices=("low", "medium", "high"), default="high")
    parser.add_argument("--free", action="store_true", help="Solo decir cuánto costaría.")
    parser.add_argument("--yes", action="store_true", help="No preguntar antes de gastar.")
    return parser


def pick(asked: list[str] | None, settings: Settings, console: Console) -> list[str]:
    """Who sits the exam. Asked for by name, they all have to; ours are only a
    suggestion, so the ones no longer on sale or without a key are left out."""
    if asked:
        prices_of(asked)
        return list(dict.fromkeys(asked))
    models = []
    for model in dict.fromkeys([settings.anthropic_model, *CANDIDATES]):
        key = settings.openrouter_api_key if is_openrouter(model) else settings.anthropic_api_key
        if not key:
            console.print(f"[yellow]Sin {model}: falta su clave en el .env.[/yellow]")
            continue
        try:
            prices_of([model])
        except UnknownModelPriceError as exc:
            console.print(f"[yellow]{escape(str(exc))}[/yellow]")
            continue
        models.append(model)
    return models


def run(args: argparse.Namespace, settings: Settings, console: Console) -> int:
    problems, times = load_problems(), max(1, args.times)
    models = pick(args.models, settings, console)
    if not models:
        console.print("[red]No hay ningún modelo que examinar.[/red]")
        return 2
    calls = len(problems) * times
    most = most_it_can_cost(models, calls, INPUT_TOKENS)
    console.print(
        f"{len(problems)} problemas × {times} × {', '.join(models)}. "
        f"Se cobra a tus cuentas: a lo más unos {most:.2f} USD, normalmente bastante menos."
    )
    if args.free:
        return 0
    if not args.yes and input("¿Sigo? (s/n) ").strip().lower() not in ("s", "si", "sí"):
        console.print("No se gastó nada.")
        return 0

    providers = {
        model: build_provider(settings.model_copy(update={"anthropic_model": model}), args.effort)
        for model in models
    }
    prompt = PromptSpec.from_file(PROMPT)
    results = {model: Marks() for model in models}
    grader = Grader()
    # Four at a time for each model, so that a slow one does not hold up the rest.
    pools = {model: ThreadPoolExecutor(4) for model in models}
    try:
        jobs = {
            pools[model].submit(sit, provider, problem, prompt, grader): (
                model,
                problem,
            )
            for model, provider in providers.items()
            for problem in problems
            for _ in range(times)
        }
        for done, job in enumerate(as_completed(jobs), start=1):
            model, problem = jobs[job]
            wrong, usage = job.result()
            results[model].add(problem.area, wrong is None, usage)
            mark = "bien" if wrong is None else f"MAL · {wrong[:160]}"
            console.print(
                escape(f"[{done}/{len(jobs)}] {model} · {problem.id}: {mark}"), highlight=False
            )
    finally:
        for pool in pools.values():
            pool.shutdown(cancel_futures=True)
        grader.close()
    console.print()
    render(console, results)
    return 0


def main(argv: list[str] | None = None) -> int:
    console = Console()
    try:
        return run(build_parser().parse_args(argv), get_settings(), console)
    except (MissingApiKeyError, ProviderError, UnknownModelPriceError) as exc:
        console.print(f"[red]{escape(str(exc))}[/red]")
        return 2


if __name__ == "__main__":
    sys.exit(main())
