"""Would a cheaper model read as well? Measured on reviews already made.

    python -m app.compare                               # today's models and Haiku 5.5
    python -m app.compare --limit 5 --effort medium
    python -m app.compare --models claude-haiku-5-5 --from <respaldo.tar.gz>
    python -m app.compare --models openai/gpt-6-luna deepseek/deepseek-v4.1-flash   # OpenRouter

Each saved review is read again by each model and compared with the steps as
they stand, corrections included. It is a first look, not the test bank: a
review nobody corrected holds whatever the model of that day read, right or
wrong, so today's model starts with an advantage and every difference is printed
to be judged by eye. `app.eval` is still what decides (SPEC 12.4).

It calls the API, so it says the most it can cost and asks first.
"""

from __future__ import annotations

import argparse
import sys
from dataclasses import dataclass, field
from pathlib import Path

from rich.console import Console
from rich.markup import escape
from rich.table import Table
from sqlmodel import Session, col

from app.backup import BackupError
from app.case import image_of, reviews, usable
from app.cli_common import MissingApiKeyError, build_provider, prices_of
from app.config import Settings, get_settings
from app.db import Check, current_steps
from app.evaluation.cases import TruthStep
from app.evaluation.scoring import align
from app.llm.base import LLMProvider, ProviderError
from app.llm.structured import MAX_OUTPUT_TOKENS
from app.llm.usage import UnknownModelPriceError, estimate_cost
from app.recognition.service import recognize
from app.schemas import Step, VerificationStatus
from app.subjects.loader import SubjectConfig, load_subject
from app.verification.runner import verify

CHEAP = "claude-haiku-5-5"
#: More than a page has ever taken: prompt, schema and image together.
MOST_INPUT_TOKENS = 10_000


@dataclass
class Tally:
    """What one model did over all the reviews."""

    reviews: int = 0
    steps: int = 0
    same: int = 0
    #: Reviews where it marks an error and the reference has none, and the reverse.
    accused: list[str] = field(default_factory=list)
    missed: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)
    cost_usd: float = 0.0
    latency_ms: int = 0


def ours(settings: Settings) -> list[str]:
    """Today's model, the cheap one and the one that confirms, without the empty ones."""
    return [m for m in (settings.anthropic_model, CHEAP, settings.anthropic_model_confirm) if m]


def has_error(subject: SubjectConfig, steps: list[Step], settings: Settings) -> bool:
    result = verify(subject, steps, timeout_seconds=settings.verify_timeout_seconds)
    return result.count(VerificationStatus.ERROR) > 0


def as_truth(steps: list[Step]) -> list[TruthStep]:
    return [
        TruthStep(id=s.id, latex=s.latex, sympy=s.sympy, kind=s.kind, relation=s.relation)
        for s in steps
    ]


def compare_one(
    check: Check, image: Path, provider: LLMProvider, tally: Tally, settings: Settings
) -> list[str]:
    """Read one review again. Returns what it read differently, one line each."""
    subject = load_subject(check.subject)
    known, _ = current_steps(check)
    name = check.id[:8]
    try:
        # Never from the cache: its key does not know how hard the model thought.
        read = recognize(image, subject, provider, settings=settings, use_cache=False)
    except ProviderError as exc:
        tally.failed.append(name)
        return [f"no pudo leerla: {exc}"]

    found = align(as_truth(known), read.steps, subject)
    tally.reviews += 1
    tally.steps += len(known)
    tally.same += len(found.matched)
    if read.usage:
        tally.cost_usd += read.usage.cost_usd
        tally.latency_ms += read.usage.latency_ms

    before, now = (has_error(subject, steps, settings) for steps in (known, read.steps))
    if now and not before:
        tally.accused.append(name)
    if before and not now:
        tally.missed.append(name)

    return [f"guardado:  {known[t].latex}" for t in found.missed] + [
        f"leyó:      {read.steps[p].latex}" for p in found.invented
    ]


def most_it_can_cost(models: list[str], calls: int, input_tokens: int = MOST_INPUT_TOKENS) -> float:
    prices = prices_of(models)
    each = (estimate_cost(m, input_tokens, MAX_OUTPUT_TOKENS, prices=prices) for m in models)
    return calls * sum(each)


def render(console: Console, tallies: dict[str, Tally]) -> None:
    table = Table(header_style="bold")
    for name in (
        "Modelo",
        "Renglones iguales",
        "Error de más",
        "Error que no vio",
        "Falló",
        "USD por lectura",
        "Segundos",
    ):
        table.add_column(name)
    for model, t in tallies.items():
        n = max(1, t.reviews)
        table.add_row(
            model,
            f"{t.same} de {t.steps}",
            f"{len(t.accused)} de {t.reviews}",
            f"{len(t.missed)} de {t.reviews}",
            str(len(t.failed)),
            f"{t.cost_usd / n:.4f}",
            f"{t.latency_ms / n / 1000:.0f}",
        )
    console.print(table)
    console.print(
        "«Error de más» es lo que más importa: marca un error que tu revisión guardada no tiene.\n"
        "Lo guardado no es la verdad salvo que lo hayas corregido: mira las diferencias de arriba."
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="app.compare", description="Compara modelos con tus revisiones guardadas."
    )
    parser.add_argument("--models", nargs="+", help=f"Por omisión, los de hoy y {CHEAP}.")
    parser.add_argument("--limit", type=int, default=15, help="Cuántas revisiones (15).")
    parser.add_argument(
        "--effort",
        choices=("low", "medium", "high"),
        default="high",
        help="Cuánto piensa: Rápida, Equilibrada o Cuidadosa, la de fábrica en la app.",
    )
    parser.add_argument("--from", dest="archive", type=Path, help="Un respaldo (.tar.gz).")
    parser.add_argument("--yes", action="store_true", help="No preguntar antes de gastar.")
    return parser


def run(db: Session, images: Path, args: argparse.Namespace, settings: Settings) -> int:
    console = Console()
    rows = db.exec(usable().order_by(col(Check.created_at).desc())).all()
    checks = [(c, image_of(c, images)) for c in rows]
    checks = [(c, image) for c, image in checks if image.is_file()][: max(0, args.limit)]
    if not checks:
        console.print("[yellow]No hay revisiones guardadas con su imagen.[/yellow]")
        return 1

    models = list(dict.fromkeys(args.models or ours(settings)))
    most = most_it_can_cost(models, len(checks))
    console.print(
        f"{len(checks)} revisiones × {', '.join(models)}. "
        f"Se cobra a tu cuenta: a lo más unos {most:.2f} USD, normalmente mucho menos."
    )
    if not args.yes and input("¿Sigo? (s/n) ").strip().lower() not in ("s", "si", "sí"):
        console.print("No se gastó nada.")
        return 0

    tallies = {model: Tally() for model in models}
    providers = {
        model: build_provider(settings.model_copy(update={"anthropic_model": model}), args.effort)
        for model in models
    }
    for check, image in checks:
        console.print(f"\n[bold]{check.id[:8]}[/bold] · {check.subject}")
        for model, provider in providers.items():
            different = compare_one(check, image, provider, tallies[model], settings)
            console.print(f"  {model}: {'distinto' if different else 'igual'}")
            for line in different:
                console.print(f"    {escape(line)}", highlight=False)
    console.print()
    render(console, tallies)
    return 0


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        with reviews(args.archive) as (db, images):
            return run(db, images, args, get_settings())
    except (MissingApiKeyError, BackupError, ProviderError, UnknownModelPriceError) as exc:
        Console().print(f"[red]{escape(str(exc))}[/red]")
        return 2


if __name__ == "__main__":
    sys.exit(main())
