"""HTTP API (SPEC 7): a thin wrapper over recognition and verification.

The endpoints add what a network boundary needs -- a token, a spend limit,
size limits, persistence -- and nothing else. Reading the image and checking
the steps are the same pure functions the CLIs use (ADR 0001).

Run from backend/:
    py -3.12 -m uv run python -m uvicorn app.api.main:app --port 8000
"""

# No "from __future__ import annotations" here: FastAPI resolves the endpoint
# annotations at runtime, and the dependencies below are local to create_app().

import json
import re
import secrets
import threading
import time
import uuid
from collections.abc import Iterator
from contextlib import asynccontextmanager, contextmanager
from datetime import UTC, datetime
from pathlib import Path, PureWindowsPath
from typing import Annotated

from fastapi import Depends, FastAPI, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from PIL import UnidentifiedImageError
from pydantic import BaseModel
from sqlmodel import Session, func, select

from app.accounts import CONSENT_FIRST, agreed, erase_again, session_for
from app.api.accounts import add_account_routes
from app.api.assets import add_asset_routes
from app.api.common import Charge, UsageSummary
from app.api.credits import add_credit_routes
from app.api.errors import ErrorOut, add_error_routes, entries_of, follow_correction
from app.api.keepalive import KeepAlive
from app.api.limits import BodyLimit, PlainAnswers
from app.api.notebooks import add_notebook_routes, pages_of_copy
from app.api.practice import (
    EXAM_LOCKED,
    Core,
    ExerciseOut,
    PracticeProgress,
    add_practice_routes,
    exam_locked,
    exercise_of,
    settle,
)
from app.api.search import add_search_routes
from app.backup import due as backup_due
from app.backup import note_erased
from app.backup import read_status as backup_status
from app.backup import run_once as backup_once
from app.cli_common import MissingApiKeyError, build_provider
from app.config import Settings, get_settings
from app.credits import NotEnough, Purse, balance
from app.db import (
    CONFIRM,
    AuthSession,
    ChatMessage,
    Check,
    Exercise,
    Report,
    UsageLog,
    confirmations,
    current_steps,
    dump_steps,
    make_engine,
    migrate,
    month_spend,
    month_start,
)
from app.llm.base import ChatTurn, LLMProvider, PreparedImage, ProviderError
from app.mail import Mailer, smtp_mailer
from app.ownership import OWNER, OwnedSession, bytes_of, folder_for, owner_of, taken
from app.recognition.image import prepare_image
from app.recognition.service import recognize
from app.schemas import (
    Explanation,
    Hint,
    RecognitionResult,
    Solution,
    Step,
    StepKind,
    StepRelation,
    Usage,
    VerificationResult,
    VerificationStatus,
)
from app.search import index_if_empty, reindex
from app.subjects.loader import SubjectConfig, SubjectNotFoundError, load_subject_cached
from app.tutor import chat as tutor_chat
from app.tutor.correction import MAX_LATEX_CHARS, UnknownStepError, correct_step
from app.tutor.explain import build_explanation
from app.tutor.hint import build_hint
from app.tutor.solve import NothingToSolveError, build_solution
from app.verification.pool import VerifierPool
from app.verification.runner import verify, verify_recognition

#: What the notebook may ask for in its "speed" setting. The slower, more
#: thorough levels stay a deliberate choice in .env, not a tap in the app.
EFFORTS = frozenset({"low", "medium", "high"})

#: A selection is a PNG of pen strokes on white; a few hundred KB is typical.
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
#: Said under a review whose mistake nobody read twice.
NOT_CONFIRMED = (
    "No pude confirmar este error con una segunda lectura: antes de corregir, "
    "revisa que la transcripción diga lo que escribiste."
)
MAX_STROKES_BYTES = 40 * 1024 * 1024


class ChatLine(BaseModel):
    role: str
    content: str
    #: The question came with a selection of the page.
    attached: bool = False


class ChatHistory(BaseModel):
    messages: list[ChatLine]


def sse(event: str, data: dict) -> str:
    """One server-sent event. The payload is JSON so a newline in the text
    cannot be mistaken for the end of the event."""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


class BackupState(BaseModel):
    #: The daily backup runs inside this server.
    enabled: bool
    #: Archives are also copied somewhere that is not this server.
    offsite: bool
    #: How the last run went; null when none has run yet.
    ok: bool | None = None
    at: str | None = None
    detail: str = ""


class PlotResponse(BaseModel):
    """What "Graficar" gives back (SPEC 6.10). The notebook draws `tree` itself."""

    plottable: bool
    #: Why not, in Spanish, when it cannot be drawn.
    reason: str = ""
    #: The equation as it was read, for the card's title.
    latex: str = ""
    #: LaTeX of what the curve gives (the "y"), and the name of its variable.
    label: str = ""
    variable: str = ""
    #: The second variable, when it is a surface z = f(x, y).
    variable2: str | None = None
    #: Nested {"n"|"v"|"op"|"f"} nodes; see app/plotting.py.
    tree: dict | None = None
    cost_usd: float
    usage: UsageSummary


class CheckResponse(BaseModel):
    """A review as it stands now. Every endpoint that changes one returns this."""

    id: str
    #: The steps are the current ones: as read, with the student's corrections applied.
    recognition: RecognitionResult
    verification: VerificationResult
    #: Ids of the steps the student retyped.
    corrected: list[str] = []
    hint: Hint | None = None
    explanation: Explanation | None = None
    solution: Solution | None = None
    #: The steps of this review the student saved in the error bank.
    errors: list[ErrorOut] = []
    #: The student said this review is wrong (servers with accounts).
    reported: bool = False
    #: The practice exercise this review attempts, and what the attempt did to
    #: the streak of the mistake it targets (only on the call that scored it).
    exercise: ExerciseOut | None = None
    progress: PracticeProgress | None = None
    #: What this call cost, not the review's running total.
    cost_usd: float
    #: Where this call's time went, in seconds: waiting for the model, and
    #: checking the steps. The rest of what the user waited is network.
    model_seconds: float = 0.0
    verify_seconds: float = 0.0
    usage: UsageSummary


class StoredCheck(BaseModel):
    """A review with what the notebook needs to put it back on its page."""

    check: CheckResponse
    page_id: str
    strokes: list[dict]
    created_at: datetime
    chat: list[ChatLine]


class NotebookChecks(BaseModel):
    checks: list[StoredCheck]


def strokes_of(row: Check) -> list[dict]:
    """The ink a review was made from; empty when it was not sent or is unreadable."""
    try:
        strokes = json.loads(row.strokes_json or "[]")
    except ValueError:
        return []
    return (
        strokes if isinstance(strokes, list) and all(isinstance(s, dict) for s in strokes) else []
    )


def create_app(
    settings: Settings | None = None,
    provider: LLMProvider | None = None,
    mailer: Mailer | None = None,
    confirmer: LLMProvider | None = None,
) -> FastAPI:
    """Build the app. Tests pass their own settings, fake providers and a fake mailer."""
    settings = settings or get_settings()
    if settings.accounts_enabled:
        # The cache of readings knows nothing about people.
        settings = settings.model_copy(update={"recognition_cache_enabled": False})
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    images_dir = settings.data_dir / "images"
    images_dir.mkdir(exist_ok=True)
    migrate(settings.resolved_database_url)
    engine = make_engine(settings.resolved_database_url)
    if settings.accounts_enabled:
        # A backup from before someone deleted their account brings it back: not for long.
        erase_again(engine, settings)
    index_if_empty(engine)  # reviews made before the search index existed
    # A personal server has no credits: whoever pays the bill is the one writing.
    purse = Purse(engine, settings) if settings.accounts_enabled else None

    # Verification processes for the life of the server. Starting one and importing
    # SymPy costs seconds on Windows; paying that on every review would eat a third
    # of the 15 s budget (SPEC 10).
    verifiers = VerifierPool(settings.verify_workers, settings.verify_timeout_seconds)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        # Warm up in the background so the server answers health checks at once.
        step = Step(
            id="s1",
            latex="x",
            sympy="x",
            kind=StepKind.EXPRESSION,
            relation=StepRelation.GIVEN,
            confidence=1.0,
        )
        general = load_subject_cached("general")
        verifiers.warm(lambda worker: verify(general, [step], worker=worker))

        stop = threading.Event()

        def keep_backups() -> None:
            # Looked at every few minutes rather than slept on for a day: a server
            # that was off at the usual hour catches up as soon as it is back.
            while not stop.is_set():
                if backup_due(settings):
                    backup_once(settings)
                stop.wait(600)

        if settings.backup_enabled:
            threading.Thread(target=keep_backups, daemon=True).start()
        yield
        stop.set()
        verifiers.close()

    app = FastAPI(title="Write", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.add_middleware(KeepAlive)

    def allowed(token: str) -> bool:
        if settings.accounts_enabled:
            return session_for(engine, token) is not None
        # Without a token of its own the server answers 503 to all, whatever they send.
        mine = settings.app_token.encode()
        return bool(mine) and secrets.compare_digest(token.encode(), mine)

    app.add_middleware(BodyLimit, allowed=allowed)
    app.add_middleware(PlainAnswers)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.origins,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        # Content-Type: the error bank takes JSON, so "not sent" and "cleared" differ.
        allow_headers=["Authorization", "Content-Type"],
    )

    def token_of(authorization: Annotated[str | None, Header()] = None) -> str:
        return (authorization or "").removeprefix("Bearer ").strip()

    def require_session(sent: Annotated[str, Depends(token_of)]) -> AuthSession:
        found = session_for(engine, sent)
        if found is None:
            raise HTTPException(401, "Tu sesión se cerró. Vuelve a entrar con tu correo.")
        return found

    def require_token(sent: Annotated[str, Depends(token_of)]) -> str:
        if not settings.app_token:
            raise HTTPException(503, "El backend no tiene APP_TOKEN configurado en backend/.env.")
        # Constant-time comparison: do not leak how much of the token matched.
        if not secrets.compare_digest(sent.encode(), settings.app_token.encode()):
            raise HTTPException(401, "Token incorrecto. Revisa el token en los ajustes de la app.")

        return OWNER

    def require_account(who: Annotated[AuthSession, Depends(require_session)]) -> str:
        return who.user_id

    # Who is asking: an account, or the only person of a personal server.
    owner = require_account if settings.accounts_enabled else require_token

    def session(me: Annotated[str, Depends(owner)]) -> Iterator[Session]:
        with OwnedSession(engine, me) as db:
            yield db

    Db = Annotated[Session, Depends(session)]
    Me = Annotated[str, Depends(owner)]
    auth = [Depends(owner)]

    def seen(usd: float) -> float:
        """Money as shown to whoever asks. An account pays in credits: what a call
        costs whoever runs the server is not its business."""
        return 0.0 if purse else round(usd, 4)

    def summary(db: Session) -> UsageSummary:
        return UsageSummary(
            month_spend_usd=seen(month_spend(db)),
            budget_usd=seen(settings.monthly_budget_usd),
            checks_this_month=db.exec(
                select(func.count()).select_from(Check).where(Check.created_at >= month_start())
            ).one(),
            credits=balance(db, settings).total if purse else None,
        )

    @app.get("/api/ping")
    def ping() -> dict[str, bool]:
        """For the host's health check: says the process is up, and nothing else.
        Open to anyone, so it must never say more than this."""
        return {"ok": True}

    @app.get("/api/health", dependencies=auth)
    def health() -> dict[str, bool]:
        return {"ok": True}

    @app.get("/api/backup/status", dependencies=auth)
    def backup_state() -> BackupState:
        """Whether the server is being backed up, and how the last run went."""
        last = backup_status(settings)
        return BackupState(
            enabled=settings.backup_enabled,
            offsite=bool(settings.backup_remote),
            ok=last.get("ok"),
            at=last.get("at"),
            # What went wrong names folders and services: for whoever runs this only.
            detail="" if settings.accounts_enabled else last.get("detail", ""),
        )

    @app.get("/api/usage", dependencies=auth)
    def usage(db: Db) -> UsageSummary:
        return summary(db)

    def refuse_over_budget(db: Session) -> None:
        # Refuse before spending: once the month's budget is used up, no call is made.
        # It is the server's budget: what everybody spent counts.
        spent = month_spend(db, everyone=True)
        if spent >= settings.monthly_budget_usd and settings.accounts_enabled:
            raise HTTPException(402, "Write llegó a su límite de IA de este mes. Vuelve pronto.")
        if spent >= settings.monthly_budget_usd:
            raise HTTPException(
                402,
                f"Se alcanzó el límite mensual de gasto ({spent:.2f} de "
                f"{settings.monthly_budget_usd:.2f} USD). Súbelo en MONTHLY_BUDGET_USD "
                "o espera al mes siguiente.",
            )

    # One client per model and effort level, kept for the life of the server: building a
    # new one for every request also opened a new connection every time.
    providers: dict[tuple[str, str | None], LLMProvider] = {}

    def model(effort: str | None = None, name: str | None = None) -> LLMProvider:
        if effort is not None and effort not in EFFORTS:
            raise HTTPException(422, "La velocidad pedida no existe. Usa low, medium o high.")
        if provider is not None:
            return provider
        name = name or settings.anthropic_model
        if (name, effort) not in providers:
            chosen = settings.model_copy(update={"anthropic_model": name})
            try:
                providers[name, effort] = build_provider(chosen, effort)
            except MissingApiKeyError as exc:
                raise HTTPException(503, str(exc)) from exc
        return providers[name, effort]

    def charge(db: Session, endpoint: str, usage: Usage | None) -> float:
        """Record one paid call; returns its cost."""
        if usage is None or usage.cache_hit:
            return 0.0
        db.add(
            UsageLog(
                endpoint=endpoint,
                model=usage.model,
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
                cost_usd=usage.cost_usd,
            )
        )
        return usage.cost_usd

    def hold(db: Session, action: str, ref: str) -> str | None:
        """Take the credits of a call before making it. Nobody's handwriting
        reaches the model before they have said they agree."""
        if purse and not agreed(db, owner_of(db)):
            raise HTTPException(428, CONSENT_FIRST)
        try:
            return purse.hold(owner_of(db), action, ref) if purse else None
        except NotEnough as exc:
            raise HTTPException(402, str(exc)) from exc

    @contextmanager
    def paying(db: Session, action: str, ref: str = "") -> Iterator[Charge]:
        """Everything between deciding to ask the model and keeping its answer.

        Refuses before spending, and gives the credits back if anything in here
        goes wrong. The function it lends writes down what the call really cost;
        an answer that needed no model (`usage` null) is not charged."""
        refuse_over_budget(db)
        key = hold(db, action, ref)

        def settle_up(*usages: Usage | None) -> float:
            cost = sum(
                charge(db, CONFIRM if usage and usage.endpoint == CONFIRM else action, usage)
                for usage in usages
            )
            if key:
                asked = any(usage is not None and not usage.cache_hit for usage in usages)
                (purse.spend if asked else purse.let_go)(db, key)
            return cost

        try:
            yield settle_up
        except BaseException as exc:
            # Let go of the database first: giving back is a transaction of its own.
            db.rollback()
            if key:
                refused = isinstance(exc, HTTPException) and exc.status_code < 500
                purse.give_back(owner_of(db), key, failed=not refused)
            raise

    def refuse_if_exam(db: Session, row: Check) -> None:
        # Exam mode (SPEC 6.6): no help on an exercise before an attempt is handed in.
        if exam_locked(db, row):
            raise HTTPException(409, EXAM_LOCKED)

    def stored(db: Session, check_id: str) -> tuple[Check, SubjectConfig]:
        found = db.get(Check, check_id)
        if found is None:
            raise HTTPException(404, "No existe esa revisión en el backend.")
        try:
            return found, load_subject_cached(found.subject)
        except SubjectNotFoundError as exc:
            raise HTTPException(404, str(exc)) from exc

    def respond(
        db: Session,
        row: Check,
        cost: float,
        model_ms: float = 0.0,
        verify_seconds: float = 0.0,
        progress: PracticeProgress | None = None,
    ) -> CheckResponse:
        steps, corrected = current_steps(row)
        recognition = RecognitionResult.model_validate_json(row.steps_json)
        return CheckResponse(
            id=row.id,
            recognition=recognition.model_copy(update={"steps": steps}),
            verification=VerificationResult.model_validate_json(row.verification_json),
            corrected=corrected,
            hint=Hint.model_validate_json(row.hint_json) if row.hint_json else None,
            explanation=(
                Explanation.model_validate_json(row.explanation_json)
                if row.explanation_json
                else None
            ),
            solution=Solution.model_validate_json(row.solution_json) if row.solution_json else None,
            errors=entries_of(db, row.id),
            reported=bool(purse and db.get(Report, row.id)),
            exercise=exercise_of(db, row),
            progress=progress,
            cost_usd=seen(cost),
            model_seconds=round(model_ms / 1000, 2),
            verify_seconds=round(verify_seconds, 2),
            usage=summary(db),
        )

    # Requests being worked on, by id, and how many hold or wait for each.
    working: dict[str, tuple[threading.Lock, int]] = {}
    working_lock = threading.Lock()

    @contextmanager
    def one_at_a_time(key: str) -> Iterator[None]:
        """A repeat of a paid request waits for the first one, and finds it done."""
        with working_lock:
            lock, waiting = working.get(key, (threading.Lock(), 0))
            working[key] = (lock, waiting + 1)
        try:
            with lock:
                yield
        finally:
            with working_lock:
                lock, waiting = working.pop(key)
                if waiting > 1:
                    working[key] = (lock, waiting - 1)

    def alone(check_id: str) -> Iterator[None]:
        with one_at_a_time(f"help:{check_id}"):
            yield

    # Helps are paid once and then kept: two at the same time would both pay.
    paid = [*auth, Depends(alone)]

    @app.post("/api/check", dependencies=auth)
    def check(
        db: Db,
        image: UploadFile,
        subject: Annotated[str, Form()],
        strokes: Annotated[str | None, Form()] = None,
        strokes_file: UploadFile | None = None,
        effort: Annotated[str | None, Form()] = None,
        exercise_id: Annotated[str | None, Form()] = None,
        request_id: Annotated[str | None, Form()] = None,
    ) -> CheckResponse:
        """Read, verify and keep a selection. `request_id` is the notebook's own
        id for this request: sent again after a lost connection, it brings back
        the review already made instead of paying for a second one."""
        check_id = (request_id or uuid.uuid4().hex).replace("-", "").lower()
        if not re.fullmatch(r"[0-9a-f]{32}", check_id):
            raise HTTPException(422, "El identificador de la petición no es válido.")
        with one_at_a_time(check_id):
            done = db.get(Check, check_id)
            if done is not None:
                return respond(db, done, 0.0)
            if taken(db, Check, check_id):
                raise HTTPException(404, "No existe esa revisión en el backend.")
            if strokes_file is not None:
                # As a file: a form field stops at 1 MB, which a full page goes over.
                raw = strokes_file.file.read(MAX_STROKES_BYTES + 1)
                if len(raw) > MAX_STROKES_BYTES:
                    raise HTTPException(413, "Es demasiada tinta para una sola revisión.")
                strokes = raw.decode("utf-8", errors="replace")
            return new_check(db, check_id, image, subject, strokes, effort, exercise_id)

    def read_again(
        db: Session,
        path: Path,
        subject: SubjectConfig,
        effort: str | None,
        first: RecognitionResult,
        verdicts: VerificationResult,
    ) -> tuple[RecognitionResult, VerificationResult, Usage | None]:
        """Before telling a student that a line is wrong, have the stronger model
        read the page too: a cheap reading that slips makes a mistake nobody wrote
        (ADR 0027). Its reading is the one that stays. The review is never lost
        over this: if it cannot be done, the mistake is shown and says so."""
        name = settings.anthropic_model_confirm.strip()
        off = confirmer is None and (provider is not None or name in ("", first.model))
        if off or not verdicts.count(VerificationStatus.ERROR):
            return first, verdicts, None
        usage = None
        if not settings.accounts_enabled or confirmations(db) < settings.monthly_confirmations:
            try:
                again = recognize(path, subject, confirmer or model(effort, name), settings)
                if again.usage:
                    usage = again.usage.model_copy(update={"endpoint": CONFIRM})
                if any(step.is_symbolic for step in again.steps):
                    with verifiers.borrow() as worker:
                        return again, verify_recognition(subject, again, worker=worker), usage
            except (ProviderError, HTTPException):
                pass
        noted = first.model_copy(update={"warnings": [*first.warnings, NOT_CONFIRMED]})
        return noted, verdicts, usage

    def new_check(
        db: Session,
        check_id: str,
        image: UploadFile,
        subject: str,
        strokes: str | None,
        effort: str | None,
        exercise_id: str | None,
    ) -> CheckResponse:
        try:
            subject_config = load_subject_cached(subject)
        except SubjectNotFoundError as exc:
            raise HTTPException(404, str(exc)) from exc
        if exercise_id and db.get(Exercise, exercise_id) is None:
            raise HTTPException(404, "Ese ejercicio de repaso no existe en el backend.")

        with paying(db, "check", check_id) as charged:
            data = image.file.read(MAX_UPLOAD_BYTES + 1)
            if len(data) > MAX_UPLOAD_BYTES:
                raise HTTPException(
                    413, "La imagen es demasiado grande. Selecciona una región menor."
                )

            llm = model(effort)

            # 32 hex digits, checked above: nothing else from the request reaches the path.
            path = folder_for(images_dir, owner_of(db)) / f"{check_id}.png"
            path.write_bytes(data)

            try:
                recognition = recognize(path, subject_config, llm, settings)
            except (UnidentifiedImageError, OSError) as exc:
                path.unlink(missing_ok=True)
                raise HTTPException(400, "El archivo enviado no es una imagen válida.") from exc
            except ProviderError as exc:
                path.unlink(missing_ok=True)
                raise HTTPException(502, str(exc)) from exc

            started = time.perf_counter()
            with verifiers.borrow() as worker:
                verification = verify_recognition(subject_config, recognition, worker=worker)
            verifying = time.perf_counter() - started
            usages = [recognition.usage]
            recognition, verification, again = read_again(
                db, path, subject_config, effort, recognition, verification
            )
            usages.append(again)

            cost = charged(*usages)
            row = Check(
                id=check_id,
                subject=subject_config.slug,
                image_path=str(path),
                strokes_json=strokes,
                steps_json=recognition.model_dump_json(),
                verification_json=verification.model_dump_json(),
                model=recognition.model,
                prompt_version=recognition.prompt_version,
                exercise_id=exercise_id or None,
            )
            db.add(row)
            progress = settle(db, row, recognition.steps, verification)
            reindex(db, row)
            db.commit()
            reading = sum(u.latency_ms for u in usages if u and not u.cache_hit)
            return respond(db, row, cost, reading, verifying, progress)

    @app.post("/api/plot", dependencies=auth)
    def plot(
        db: Db,
        image: UploadFile,
        subject: Annotated[str, Form()],
        effort: Annotated[str | None, Form()] = None,
        surfaces: Annotated[bool, Form()] = False,
    ) -> PlotResponse:
        """Read the selected equation and say how to draw it. Reading costs like a review.
        `surfaces`: the notebook can draw z = f(x, y). One that does not say so
        would take the second variable for the first and draw something else."""
        try:
            subject_config = load_subject_cached(subject)
        except SubjectNotFoundError as exc:
            raise HTTPException(404, str(exc)) from exc
        with paying(db, "plot") as charged:
            data = image.file.read(MAX_UPLOAD_BYTES + 1)
            if len(data) > MAX_UPLOAD_BYTES:
                raise HTTPException(
                    413, "La imagen es demasiado grande. Selecciona una región menor."
                )
            llm = model(effort)
            # Read and thrown away: the graph is kept by the notebook, with the page.
            path = folder_for(images_dir, owner_of(db)) / f"plot-{uuid.uuid4().hex}.png"
            path.write_bytes(data)
            try:
                recognition = recognize(path, subject_config, llm, settings)
            except (UnidentifiedImageError, OSError) as exc:
                raise HTTPException(400, "El archivo enviado no es una imagen válida.") from exc
            except ProviderError as exc:
                raise HTTPException(502, str(exc)) from exc
            finally:
                path.unlink(missing_ok=True)

            with verifiers.borrow() as worker:
                found = worker.plot(
                    subject_config.model_dump(mode="json"),
                    [step.model_dump(mode="json") for step in recognition.steps],
                    surfaces,
                )
            cost = charged(recognition.usage)
            db.commit()
            return PlotResponse(**found, cost_usd=seen(cost), usage=summary(db))

    @app.get("/api/notebooks/{notebook_id}/checks", dependencies=auth)
    def notebook_checks(db: Db, notebook_id: str) -> NotebookChecks:
        """Every review made on the pages of a notebook the server keeps, so a
        recovered notebook gets its reviews back and not only its ink. They are
        matched by page: the strokes of a review say which page they were on."""
        pages = pages_of_copy(
            folder_for(settings.data_dir / "notebooks", owner_of(db)), notebook_id
        )
        found = []
        for row in db.exec(select(Check).order_by(Check.created_at)).all():
            strokes = strokes_of(row)
            if not strokes or strokes[0].get("page_id") not in pages:
                continue
            try:
                body = respond(db, row, 0.0)
            except ValueError:
                continue  # written by a version this one cannot read: skip it, not all
            created = row.created_at
            found.append(
                StoredCheck(
                    check=body,
                    page_id=strokes[0]["page_id"],
                    strokes=strokes,
                    created_at=created if created.tzinfo else created.replace(tzinfo=UTC),
                    chat=[
                        ChatLine(role=c.role, content=c.content, attached=bool(c.image_path))
                        for c in conversation(db, row.id)
                    ],
                )
            )
        return NotebookChecks(checks=found)

    @app.get("/api/checks/{check_id}", dependencies=auth)
    def read_check(db: Db, check_id: str) -> CheckResponse:
        """A review as it stands, for a device that does not hold a copy (a search hit)."""
        row, _ = stored(db, check_id)
        return respond(db, row, 0.0)

    @app.post("/api/checks/{check_id}/steps/{step_id}", dependencies=paid)
    def correct(
        db: Db,
        check_id: str,
        step_id: str,
        latex: Annotated[str, Form()],
        effort: Annotated[str | None, Form()] = None,
    ) -> CheckResponse:
        """The student retyped a misread step: restructure it and verify again."""
        row, subject_config = stored(db, check_id)
        steps, _ = current_steps(row)
        current = next((s for s in steps if s.id == step_id), None)
        if current is None:
            raise HTTPException(404, f"La revisión no tiene un paso '{step_id}'.")
        latex = latex.strip()
        if not latex:
            raise HTTPException(422, "Escribe el paso antes de guardarlo.")
        if len(latex) > MAX_LATEX_CHARS:
            raise HTTPException(422, "El paso es demasiado largo. Corrige un renglón a la vez.")
        if latex == current.latex.strip():
            # Nothing changed: nothing to pay for. But saving a doubtful reading
            # as it stands is the student saying "yes, that is what I wrote".
            if current.is_low_confidence:
                confirmed = [
                    s.model_copy(update={"confidence": 1.0}) if s.id == step_id else s
                    for s in steps
                ]
                row.corrected_steps_json = dump_steps(confirmed)
                db.add(row)
                db.commit()  # same text as before: the search index needs nothing
            return respond(db, row, 0.0)

        with paying(db, "correct", check_id) as charged:
            try:
                updated, usage, _ = correct_step(
                    subject_config, steps, step_id, latex, model(effort)
                )
            except UnknownStepError as exc:
                raise HTTPException(404, str(exc)) from exc
            except ProviderError as exc:
                raise HTTPException(502, str(exc)) from exc

            started = time.perf_counter()
            with verifiers.borrow() as worker:
                verification = verify(subject_config, updated, worker=worker)
            verifying = time.perf_counter() - started

            cost = charged(usage)
            row.corrected_steps_json = dump_steps(updated)
            row.verification_json = verification.model_dump_json()
            # Written for the old reading; none of it applies any more.
            row.hint_json = row.explanation_json = row.solution_json = None
            db.add(row)
            # A saved "mistake" that was only a misreading leaves the error bank.
            follow_correction(db, row.id, updated, verification)
            # If this review decided a practice exercise, the corrected reading decides it again.
            progress = settle(db, row, updated, verification)
            reindex(db, row)
            db.commit()
            return respond(db, row, cost, usage.latency_ms, verifying, progress)

    @app.post("/api/checks/{check_id}/hint", dependencies=paid)
    def hint(db: Db, check_id: str, effort: Annotated[str | None, Form()] = None) -> CheckResponse:
        """Level 1 (SPEC 2.5): which step fails and a nudge, without the answer."""
        row, subject_config = stored(db, check_id)
        if row.hint_json:
            return respond(db, row, 0.0)  # already paid for; a correction clears it

        refuse_if_exam(db, row)
        with paying(db, "hint", check_id) as charged:
            steps, _ = current_steps(row)
            verification = VerificationResult.model_validate_json(row.verification_json)
            try:
                result, usage = build_hint(
                    subject_config, steps, verification, model(effort), picture_of(row)
                )
            except ProviderError as exc:
                raise HTTPException(502, str(exc)) from exc

            cost = charged(usage)
            row.hint_json = result.model_dump_json()
            db.add(row)
            reindex(db, row)
            db.commit()
            return respond(db, row, cost, usage.latency_ms if usage else 0)

    def picture_at(path: Path | str, me: str) -> PreparedImage | None:
        # Paths are stored whole. After moving from the laptop to the server (or
        # restoring elsewhere) they name a folder that is not there, so look the
        # file up by its name; PureWindowsPath splits on both kinds of slash.
        mine = folder_for(images_dir, me)
        for candidate in (Path(path), mine / PureWindowsPath(path).name):
            try:
                return prepare_image(candidate, settings.max_image_edge)
            except (OSError, UnidentifiedImageError):
                continue
        return None  # the tutor still works from the transcription alone

    def picture_of(row: Check) -> PreparedImage | None:
        return picture_at(row.image_path, row.owner_id)

    def verifier_for(subject_config: SubjectConfig, spent: list[float]):
        """The verifier as the tutor calls it; `spent` collects how long it took."""

        def run(steps: list[Step]) -> VerificationResult:
            started = time.perf_counter()
            with verifiers.borrow() as worker:
                result = verify(subject_config, steps, worker=worker)
            spent.append(time.perf_counter() - started)
            return result

        return run

    @app.post("/api/checks/{check_id}/level/2", dependencies=paid)
    def explain(
        db: Db, check_id: str, effort: Annotated[str | None, Form()] = None
    ) -> CheckResponse:
        """Level 2 (SPEC 2.5): why each step holds, what went wrong and the corrected step."""
        row, subject_config = stored(db, check_id)
        if row.explanation_json:
            return respond(db, row, 0.0)  # already paid for; a correction clears it

        refuse_if_exam(db, row)
        with paying(db, "explain", check_id) as charged:
            steps, _ = current_steps(row)
            verification = VerificationResult.model_validate_json(row.verification_json)
            spent: list[float] = []
            try:
                result, usage = build_explanation(
                    subject_config,
                    steps,
                    verification,
                    model(effort),
                    verifier_for(subject_config, spent),
                    picture_of(row),
                )
            except ProviderError as exc:
                raise HTTPException(502, str(exc)) from exc

            cost = charged(usage)
            row.explanation_json = result.model_dump_json()
            row.max_level_shown = max(row.max_level_shown, 2)
            db.add(row)
            reindex(db, row)
            db.commit()
            return respond(db, row, cost, usage.latency_ms, sum(spent))

    @app.post("/api/checks/{check_id}/solve", dependencies=paid)
    def solve(db: Db, check_id: str, effort: Annotated[str | None, Form()] = None) -> CheckResponse:
        """Level 3 (SPEC 6.4): the worked solution, verified before it is shown."""
        row, subject_config = stored(db, check_id)
        if row.solution_json:
            return respond(db, row, 0.0)

        refuse_if_exam(db, row)
        with paying(db, "solve", check_id) as charged:
            steps, _ = current_steps(row)
            verification = VerificationResult.model_validate_json(row.verification_json)
            spent = []
            try:
                result, usages = build_solution(
                    subject_config,
                    steps,
                    verification,
                    model(effort),
                    verifier_for(subject_config, spent),
                    picture_of(row),
                )
            except NothingToSolveError as exc:
                raise HTTPException(422, str(exc)) from exc
            except ProviderError as exc:
                raise HTTPException(502, str(exc)) from exc

            cost = charged(*usages)
            row.solution_json = result.model_dump_json()
            row.max_level_shown = 3
            db.add(row)
            reindex(db, row)
            db.commit()
            return respond(db, row, cost, sum(u.latency_ms for u in usages), sum(spent))

    def conversation(db: Session, check_id: str) -> list[ChatMessage]:
        return list(
            db.exec(
                select(ChatMessage).where(ChatMessage.check_id == check_id).order_by(ChatMessage.id)
            ).all()
        )

    @app.get("/api/checks/{check_id}/chat", dependencies=auth)
    def chat_history(db: Db, check_id: str) -> ChatHistory:
        stored(db, check_id)
        return ChatHistory(
            messages=[
                ChatLine(role=m.role, content=m.content, attached=bool(m.image_path))
                for m in conversation(db, check_id)
            ]
        )

    @app.post("/api/checks/{check_id}/chat", dependencies=auth)
    def chat(
        db: Db,
        check_id: str,
        message: Annotated[str, Form()],
        effort: Annotated[str | None, Form()] = None,
        image: UploadFile | None = None,
    ) -> StreamingResponse:
        """Ask the tutor about this review (SPEC 6.5), optionally showing it
        another selection of the page (`image`). The answer arrives as it
        is written, as server-sent events: `delta` with a piece of text, then
        `done` with the cost, or `error`."""
        row, subject_config = stored(db, check_id)
        message = message.strip()
        if not message:
            raise HTTPException(422, "Escribe tu pregunta.")
        if len(message) > tutor_chat.MAX_MESSAGE_CHARS:
            raise HTTPException(422, "La pregunta es demasiado larga. Hazla más corta.")
        refuse_if_exam(db, row)
        refuse_over_budget(db)
        llm = model(effort)

        # Kept only once the answer is complete, like the question it came with.
        attached: PreparedImage | None = None
        me = owner_of(db)
        attachment = folder_for(images_dir, me) / f"chat-{uuid.uuid4().hex}.png"
        if image is not None:
            data = image.file.read(MAX_UPLOAD_BYTES + 1)
            if len(data) > MAX_UPLOAD_BYTES:
                raise HTTPException(
                    413, "La imagen es demasiado grande. Selecciona una región menor."
                )
            attachment.write_bytes(data)
            attached = picture_at(attachment, me)
            if attached is None:
                attachment.unlink(missing_ok=True)
                raise HTTPException(400, "El archivo enviado no es una imagen válida.")

        steps, _ = current_steps(row)
        context = tutor_chat.build_context(
            steps,
            VerificationResult.model_validate_json(row.verification_json),
            Hint.model_validate_json(row.hint_json) if row.hint_json else None,
            Explanation.model_validate_json(row.explanation_json) if row.explanation_json else None,
            Solution.model_validate_json(row.solution_json) if row.solution_json else None,
        )
        turns = tutor_chat.recent(
            [
                ChatTurn(m.role, m.content, picture_at(m.image_path, me) if m.image_path else None)
                for m in conversation(db, check_id)
            ]
            + [ChatTurn("user", message, attached)]
        )
        prompt = tutor_chat.build_prompt(subject_config)
        picture = picture_of(row)

        try:
            key = hold(db, "chat", check_id)  # the last thing that can refuse
        except HTTPException:
            attachment.unlink(missing_ok=True)
            raise

        def events() -> Iterator[str]:
            try:
                yield from answering()
            finally:
                # If the answer was kept, its price is settled and this does nothing.
                # A student who leaves half way does not cut it short (KeepAlive):
                # it is finished, kept for when they come back, and charged.
                if key:
                    purse.give_back(me, key, failed=True)

        def answering() -> Iterator[str]:
            answer: list[str] = []
            usage: Usage | None = None
            try:
                for piece in llm.chat(prompt, context, turns, picture):
                    if isinstance(piece, Usage):
                        usage = piece
                    else:
                        answer.append(piece)
                        yield sse("delta", {"text": piece})
            except ProviderError as exc:
                # Nothing is stored: the question can simply be asked again.
                attachment.unlink(missing_ok=True)
                yield sse("error", {"detail": str(exc)})
                return
            # Its own session: the request's one may be closed by the time the
            # answer has finished streaming.
            with OwnedSession(engine, me) as later:
                later.add(
                    ChatMessage(
                        check_id=check_id,
                        role="user",
                        content=message,
                        image_path=str(attachment) if attached else None,
                    )
                )
                later.add(ChatMessage(check_id=check_id, role="assistant", content="".join(answer)))
                cost = charge(later, "chat", usage)
                if key:
                    purse.spend(later, key)
                asked = later.get(Check, check_id)
                if asked is not None:
                    reindex(later, asked)
                later.commit()
                yield sse(
                    "done",
                    {"cost_usd": seen(cost), "usage": summary(later).model_dump()},
                )

        return StreamingResponse(
            events(),
            media_type="text/event-stream",
            # Tell proxies on the way (the tunnel) not to hold the text back.
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    add_error_routes(app, Db, auth)
    add_search_routes(app, Db, auth)

    def make_room(me: str, more: int) -> None:
        """Refuse what does not fit in the room of an account."""
        most = settings.storage_mb * 1024 * 1024
        if purse and most and more > 0 and bytes_of(settings.data_dir, me) + more > most:
            raise HTTPException(
                413,
                f"Se llenó tu espacio en el servidor ({settings.storage_mb} MB). Tus notas siguen "
                "en este equipo; borra del servidor algún cuaderno que ya no uses.",
            )

    def erased(me: str, names: list[str]) -> None:
        note_erased(settings, me, names)

    add_notebook_routes(app, Db, auth, settings.data_dir / "notebooks", make_room, erased)
    add_asset_routes(app, Me, settings.data_dir / "assets", make_room)
    add_practice_routes(
        app,
        Db,
        auth,
        Core(
            model=model,
            paying=paying,
            seen=seen,
            summary=summary,
            verifier_for=verifier_for,
            one_at_a_time=one_at_a_time,
        ),
    )
    if purse:
        add_credit_routes(app, Db, purse, paid)
        add_account_routes(
            app,
            Annotated[AuthSession, Depends(require_session)],
            engine,
            mailer or smtp_mailer(settings),
            settings,
        )
    return app


def _app() -> FastAPI:
    return create_app()


# `uvicorn app.api.main:app` -- built lazily so importing this module (tests,
# tooling) does not touch the real database.
def __getattr__(name: str) -> FastAPI:
    if name == "app":
        return _app()
    raise AttributeError(name)
