"""Build test-bank cases from reviews stored by the API (ADR 0007).

    python -m app.case list                       # stored reviews
    python -m app.case new <review> --id ed-01    # draft a case from one
    python -m app.case confirm ed-01              # after reading and fixing the draft

With the API on a server, its reviews are read out of one of its backups:

    python -m app.case --from paso-20261223-045931.tar.gz drafts

`new` copies the review's image and writes its transcription as
truth.draft.json. The eval ignores the case until `confirm` promotes it.
"""

from __future__ import annotations

import argparse
import contextlib
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path, PureWindowsPath

import yaml
from rich.console import Console
from rich.table import Table
from sqlmodel import Session, col, or_, select

from app.backup import DATABASE, BackupError, unpack
from app.cli_common import STATUS_MARK
from app.config import EVAL_CASES_DIR, get_settings
from app.db import Check, ErrorEntry, Report, current_steps, make_engine, migrate
from app.evaluation.cases import DRAFT_NAME, IMAGE_NAMES, CaseMeta, pending_cases
from app.evaluation.drafting import (
    FILL_IN,
    DraftError,
    confirm_draft,
    review_draft,
    write_draft,
    write_review_page,
)
from app.ownership import OWNER, folder_for
from app.schemas import RecognitionResult, Step, VerificationResult, VerificationStatus
from app.subjects.loader import SubjectNotFoundError, load_subject


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.case",
        description="Convierte revisiones guardadas en casos del banco de pruebas.",
    )
    parser.add_argument("--cases-dir", type=Path, default=None, help="Banco alternativo de casos.")
    parser.add_argument(
        "--from",
        dest="archive",
        type=Path,
        default=None,
        metavar="RESPALDO",
        help="Lee las revisiones de un respaldo del servidor (.tar.gz) y no de esta computadora.",
    )
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("list", help="Lista las revisiones guardadas, la más reciente primero.")

    show = commands.add_parser(
        "show", help="Imprime una revisión completa, para pegarla al reportar un problema."
    )
    show.add_argument("review", help="Id de la revisión, o sus primeros caracteres.")

    drafts = commands.add_parser(
        "drafts", help="Crea un borrador por cada revisión y una página para compararlos."
    )
    drafts.add_argument(
        "--limit", type=int, default=15, help="Cuántas revisiones, de la más reciente (15)."
    )

    new = commands.add_parser("new", help="Crea el borrador de un caso desde una revisión.")
    new.add_argument("review", help="Id de la revisión, o sus primeros caracteres.")
    new.add_argument("--id", required=True, dest="case_id", help="Id del caso: ed-01.")
    new.add_argument("--topic", default="", help="Tema: variables-separables.")
    new.add_argument("--source", default="", help="De dónde salió el ejercicio.")

    confirm = commands.add_parser("confirm", help="Revisa un borrador y lo mete al banco.")
    confirm.add_argument("case_ids", nargs="+", help="Id del caso, o varios.")
    return parser


def usable():
    """My own reviews, and those of an account whose owner said they may be used."""
    shared = select(Report.check_id).where(Report.share == True)  # noqa: E712
    return select(Check).where(or_(Check.owner_id == OWNER, col(Check.id).in_(shared)))


def _find(db: Session, prefix: str) -> Check:
    matches = db.exec(usable().where(col(Check.id).startswith(prefix.lower()))).all()
    if not matches:
        raise DraftError(f"No hay ninguna revisión cuyo id empiece con '{prefix}'.")
    if len(matches) > 1:
        raise DraftError(f"'{prefix}' coincide con {len(matches)} revisiones. Escribe más letras.")
    return matches[0]


def cmd_list(console: Console, db: Session) -> int:
    checks = db.exec(usable().order_by(col(Check.created_at).desc())).all()
    if not checks:
        console.print("[yellow]Todavía no hay revisiones guardadas.[/yellow]")
        return 1
    table = Table(header_style="bold")
    for name in ("Revisión", "Fecha", "Materia", "Pasos", "Con error", "Corregidos"):
        table.add_column(name)
    for check in checks:
        steps, corrected = current_steps(check)
        verification = VerificationResult.model_validate_json(check.verification_json)
        table.add_row(
            check.id[:8],
            check.created_at.strftime("%Y-%m-%d %H:%M"),
            check.subject,
            str(len(steps)),
            str(verification.count(VerificationStatus.ERROR)),
            str(len(corrected)),
        )
    console.print(table)
    return 0


def cmd_show(db: Session, args: argparse.Namespace) -> int:
    """Everything needed to reproduce what the app said about one review, as
    plain text. No image and nothing personal: only what was read and judged."""
    check = _find(db, args.review)
    steps, corrected = current_steps(check)
    verdicts = VerificationResult.model_validate_json(check.verification_json).by_id()
    lines = [
        f"revisión {check.id[:8]} · materia {check.subject} · modelo {check.model} · "
        f"prompt {check.prompt_version}",
    ]
    for step in steps:
        verdict = verdicts.get(step.id)
        lines.append(
            f"{step.id} | {step.kind.value} | {step.relation.value} | "
            f"sale de: {','.join(step.derives_from) or '-'} | confianza {step.confidence:.2f}"
            f"{' | corregido a mano' if step.id in corrected else ''}"
        )
        lines.append(f"    latex: {step.latex}")
        lines.append(f"    sympy: {step.sympy}")
        if verdict:
            lines.append(f"    -> {verdict.status.value} ({verdict.method_used}): {verdict.detail}")
    for label, stored in (
        ("pista", check.hint_json),
        ("explicación", check.explanation_json),
        ("solución", check.solution_json),
    ):
        if stored:
            lines += ["", f"{label}: {stored}"]
    # Plain print: rich would wrap long lines and eat the brackets of a formula.
    print("\n".join(lines))
    return 0


def image_of(check: Check, images: Path) -> Path:
    """The stored path is the one of the machine that made the review; elsewhere
    only the file's name still means something."""
    image = Path(check.image_path)
    if image.is_file():
        return image
    return folder_for(images, check.owner_id) / PureWindowsPath(check.image_path).name


def _write(
    db: Session, check: Check, case_id: str, cases_dir: Path, images: Path, **meta: str
) -> tuple[Path, list[Step]]:
    """Draft one case from a stored review."""
    steps, corrected = current_steps(check)
    image = image_of(check, images)
    saved = db.exec(select(ErrorEntry).where(ErrorEntry.check_id == check.id)).all()
    recognition = RecognitionResult.model_validate_json(check.steps_json)
    notes = (
        f"Borrador generado de la revisión {check.id[:8]} "
        f"(modelo {recognition.model}, prompt {recognition.prompt_version})."
    )
    if corrected:
        notes += f" Pasos corregidos a mano en la app: {', '.join(corrected)}."
    directory = write_draft(
        cases_dir,
        case_id,
        subject=check.subject,
        image_path=image,
        steps=steps,
        verification=VerificationResult.model_validate_json(check.verification_json),
        notes=notes,
        confirmed={e.step_id: (e.error_type, e.proved) for e in saved if e.error_type},
        **meta,
    )
    return directory, steps


def cmd_drafts(
    console: Console, db: Session, args: argparse.Namespace, cases_dir: Path, images: Path
) -> int:
    """One draft per review not in the bank yet, and a page to read them on."""
    cases_dir.mkdir(parents=True, exist_ok=True)
    existing = [p.read_text(encoding="utf-8") for p in cases_dir.glob("*/meta.yaml")]
    checks = db.exec(usable().order_by(col(Check.created_at).desc())).all()
    made = 0
    for check in checks:
        if made >= args.limit:
            break
        if any(f"revisión {check.id[:8]} " in meta for meta in existing):
            continue
        if not any(step.is_symbolic for step in current_steps(check)[0]):
            continue  # nothing readable on it: nothing to measure
        number = 1
        while (cases_dir / f"{check.subject}-{number:02d}").exists():
            number += 1
        case_id = f"{check.subject}-{number:02d}"
        try:
            _write(db, check, case_id, cases_dir, images)
        except DraftError as exc:
            console.print(f"[yellow]{check.id[:8]}: {exc}[/yellow]")
            continue
        console.print(f"  {case_id}  de la revisión {check.id[:8]}", highlight=False)
        made += 1
    pending = pending_cases(cases_dir)
    if not pending:
        console.print("[yellow]No hay revisiones nuevas que convertir en casos.[/yellow]")
        return 1
    page = write_review_page(cases_dir, pending)
    console.print(
        f"\n[green]{made} borradores nuevos, {len(pending)} por revisar.[/green] "
        "Aún [bold]no cuentan[/bold] en el banco.\n\n"
        f"  1. Abre en el navegador: {page}\n"
        "  2. Compara cada foto con lo que se leyó. Si algo no coincide, corrígelo en el\n"
        "     archivo que dice la página, o borra la carpeta de ese caso.\n"
        "  3. Confirma los que estén bien:\n\n"
        f"     python -m app.case confirm {' '.join(pending)}",
        soft_wrap=True,
    )
    return 0


def cmd_new(
    console: Console, db: Session, args: argparse.Namespace, cases_dir: Path, images: Path
) -> int:
    check = _find(db, args.review)
    directory, steps = _write(
        db, check, args.case_id, cases_dir, images, topic=args.topic, source=args.source
    )
    console.print(f"[green]Borrador creado en {directory}[/green]")
    picture = next(directory / name for name in IMAGE_NAMES if (directory / name).is_file())
    console.print("\nAún [bold]no cuenta[/bold] en el banco de pruebas. Esto fue lo que se leyó:\n")
    for step in steps:
        console.print(f"  {step.id}  {step.latex}", markup=False, highlight=False)
    console.print(
        f"\n  1. Abre {picture} y compáralo renglón por renglón.\n"
        f"  2. Si algo no coincide, corrígelo en {directory / DRAFT_NAME}.",
        soft_wrap=True,
    )
    if FILL_IN in (directory / DRAFT_NAME).read_text(encoding="utf-8"):
        console.print(
            "  3. Hay pasos con error sin clasificar: pon su tipo en seeded_error.type\n"
            "     (ver backend/eval/README.md). Si los guardas en tu banco de errores con su\n"
            "     tipo antes de crear el borrador, este paso se hace solo."
        )
    console.print(f"  Al terminar: python -m app.case confirm {args.case_id}")
    return 0


def cmd_confirm(console: Console, args: argparse.Namespace, cases_dir: Path) -> int:
    refused = 0
    for case_id in args.case_ids:
        if len(args.case_ids) > 1:
            console.print(f"\n[bold]{case_id}[/bold]")
        refused += _confirm(console, case_id, cases_dir)
    if refused and len(args.case_ids) > 1:
        console.print(f"\n[yellow]{refused} caso(s) sin confirmar; ver arriba por qué.[/yellow]")
    return 1 if refused else 0


def _confirm(console: Console, case_id: str, cases_dir: Path) -> int:
    directory = cases_dir / case_id
    meta_path = directory / "meta.yaml"
    if not meta_path.is_file():
        raise DraftError(f"No existe el caso '{case_id}' en {cases_dir}.")
    meta = CaseMeta.model_validate(yaml.safe_load(meta_path.read_text(encoding="utf-8")))
    try:
        subject = load_subject(meta.subject)
    except SubjectNotFoundError as exc:
        raise DraftError(str(exc)) from exc

    review = review_draft(directory, subject)
    if review.truth and review.verification:
        verdicts = review.verification.by_id()
        table = Table(header_style="bold")
        for name in ("Paso", "Transcripción", "Esperado", "Verificador hoy"):
            table.add_column(name, overflow="fold")
        for step in review.truth.steps:
            mark, colour = STATUS_MARK[verdicts[step.id].status]
            table.add_row(
                step.id,
                step.sympy or step.latex,
                step.expected_status.value,
                f"[{colour}]{mark} {verdicts[step.id].status.value}[/{colour}]",
            )
        console.print(table)
    for warning in review.warnings:
        console.print(f"[yellow]ojo:[/yellow] {warning}")
    if review.problems:
        console.print("[red]El borrador todavía no se puede confirmar:[/red]")
        for problem in review.problems:
            console.print(f"  [red]·[/red] {problem}")
        return 1

    confirm_draft(directory)
    console.print(
        f"[green]{case_id} ya es parte del banco de pruebas.[/green] "
        "Se queda en esta computadora (no va a git): guarda una copia de la carpeta."
    )
    return 0


@contextlib.contextmanager
def reviews(archive: Path | None) -> Iterator[tuple[Session, Path]]:
    """The stored reviews and the folder of their images: this computer's, or
    the ones inside a backup, opened in a folder that is gone afterwards."""
    # Windows can keep a file busy a moment longer; that is no reason to fail.
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as work:
        if archive is None:
            settings = get_settings()
            settings.data_dir.mkdir(parents=True, exist_ok=True)
            url, images = settings.resolved_database_url, settings.data_dir / "images"
        else:
            folder = unpack(archive, Path(work))
            url, images = f"sqlite:///{(folder / DATABASE).as_posix()}", folder / "images"
        migrate(url)
        engine = make_engine(url)
        try:
            with Session(engine) as db:
                yield db, images
        finally:
            engine.dispose()


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    console = Console()
    cases_dir = args.cases_dir if args.cases_dir is not None else EVAL_CASES_DIR
    try:
        if args.command == "confirm":
            return cmd_confirm(console, args, cases_dir)
        with reviews(args.archive) as (db, images):
            if args.command == "list":
                return cmd_list(console, db)
            if args.command == "show":
                return cmd_show(db, args)
            if args.command == "drafts":
                return cmd_drafts(console, db, args, cases_dir, images)
            return cmd_new(console, db, args, cases_dir, images)
    except (DraftError, BackupError) as exc:
        console.print(f"[red]{exc}[/red]")
        return 2


if __name__ == "__main__":
    sys.exit(main())
