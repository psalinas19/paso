"""Persistence for the HTTP API (SPEC 8): reviews and spend.

Tables are created by Alembic migrations, never by `create_all`, so the schema
on disk always has a recorded history (SPEC 12.2).
"""

from __future__ import annotations

from datetime import UTC, datetime

from alembic import command
from alembic.config import Config
from pydantic import TypeAdapter
from sqlalchemy import Engine, UniqueConstraint, func
from sqlmodel import Field, Session, SQLModel, create_engine, select

from app.config import MIGRATIONS_DIR
from app.ownership import Owned
from app.schemas import RecognitionResult, Step


def _now() -> datetime:
    return datetime.now(UTC)


class Check(Owned, table=True):
    """One review: what was sent, how it was read and what the verifier said."""

    id: str = Field(primary_key=True)
    subject: str = Field(index=True)
    image_path: str
    #: Vector strokes of the selection, so old reviews can be re-recognised with
    #: better models later (SPEC 12.3). Null when the client did not send them.
    strokes_json: str | None = None
    #: What the model read, never rewritten: the reading itself is what the
    #: test bank measures.
    steps_json: str
    #: The steps after the student fixed misread ones (a JSON list of Step), or
    #: null while nothing was corrected. `verification_json` always describes
    #: the current steps.
    corrected_steps_json: str | None = None
    verification_json: str
    #: The level-1 hint (a Hint), or null when none was asked for or a later
    #: correction made it stale.
    hint_json: str | None = None
    #: Level-2 explanation (an Explanation) and level-3 solution (a Solution).
    #: Both are written for the current steps, so a correction clears them too.
    explanation_json: str | None = None
    solution_json: str | None = None
    max_level_shown: int = 1
    model: str
    prompt_version: str
    #: The practice exercise this page is an attempt at, if any (SPEC 6.6).
    exercise_id: str | None = Field(default=None, index=True)
    created_at: datetime = Field(default_factory=_now, index=True)


class ChatMessage(Owned, table=True):
    """One message of the conversation about a review (SPEC 6.5)."""

    id: int | None = Field(default=None, primary_key=True)
    check_id: str = Field(index=True)
    role: str  # "user" or "assistant"
    content: str
    #: A selection the student attached to this question, if any.
    image_path: str | None = None
    created_at: datetime = Field(default_factory=_now)


class ErrorEntry(Owned, table=True):
    """One mistake the student confirmed as theirs (SPEC 6.6): the error bank.

    A snapshot, not a pointer: the step and what the verifier said are copied
    so the bank can be read without the review, and offline on the iPad.
    """

    __table_args__ = (UniqueConstraint("check_id", "step_id", name="uq_errorentry_step"),)

    id: int | None = Field(default=None, primary_key=True)
    check_id: str = Field(index=True)
    step_id: str
    #: Slug of the subject configuration: decides the taxonomy.
    subject: str = Field(index=True)
    #: The subject as the student named it in the library; what the bank groups by.
    subject_name: str
    topic: str | None = None
    #: Id from the subject's taxonomy, or null while unclassified.
    error_type: str | None = None
    latex: str
    detail: str = ""
    #: True when the verifier proved the step wrong; false when it could not
    #: check it and the mistake is the student's (or the model's) judgement.
    proved: bool
    resolved: bool = False
    created_at: datetime = Field(default_factory=_now, index=True)


class PracticeSession(Owned, table=True):
    """One round of practice (SPEC 6.6): a handful of exercises for one subject."""

    id: str = Field(primary_key=True)
    subject: str
    subject_name: str = Field(index=True)
    #: Exam mode: no help on an exercise until an attempt at it was handed in.
    exam: bool = False
    model: str
    prompt_version: str
    created_at: datetime = Field(default_factory=_now, index=True)


class Exercise(Owned, table=True):
    """One practice exercise and how the student's first attempt at it went."""

    id: str = Field(primary_key=True)
    session_id: str = Field(index=True)
    position: int
    #: Copied from the session: the streak of a mistake is counted per subject.
    subject_name: str = Field(index=True)
    statement: str
    error_type: str | None = None
    topic: str | None = None
    answer_latex: str = ""
    #: The verifier proved the model's answer from the statement's data.
    answer_checked: bool = False
    #: pending, or how the first reviewed attempt went: passed, failed, unchecked.
    status: str = "pending"
    #: The review that decided it.
    check_id: str | None = None
    decided_at: datetime | None = None
    created_at: datetime = Field(default_factory=_now)


class NotebookBackup(Owned, table=True):
    """The server's copy of one notebook (SPEC 5): the iPad is not a permanent store.

    The notebook itself is a `.paso.json` file on disk, exactly as the app
    exports it, so it can be read without this program. This row is its index
    card: what the library needs to list it without opening the file.
    """

    #: The notebook's id on the iPad.
    id: str = Field(primary_key=True)
    title: str
    subject_name: str = ""
    semester_name: str = ""
    pages: int = 0
    strokes: int = 0
    size_bytes: int = 0
    #: Goes up with every upload. A device says which one it started from, and is
    #: refused if another device has uploaded since.
    rev: int = 0
    updated_at: datetime = Field(default_factory=_now, index=True)


#: How a second reading is written down in the usage log.
CONFIRM = "confirm"


class UsageLog(Owned, table=True):
    """One paid call. The monthly budget is enforced from this table."""

    id: int | None = Field(default=None, primary_key=True)
    endpoint: str
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0
    created_at: datetime = Field(default_factory=_now, index=True)


class CreditEntry(Owned, table=True):
    """One movement of somebody's credits. The balance is their sum (app/credits.py)."""

    __table_args__ = (UniqueConstraint("owner_id", "key", "bucket", name="uq_creditentry_key"),)

    id: int | None = Field(default=None, primary_key=True)
    #: monthly, gift, adjust; held while a call is under way, and then spent,
    #: failed (the model was asked in vain) or unused (it was not even asked).
    kind: str
    #: The month these credits belong to ("2026-12"), or "" if they do not expire.
    bucket: str = ""
    #: Negative when they are spent.
    amount: int
    action: str = ""
    #: What it was spent on: the id of the review, when there is one.
    ref: str = ""
    note: str = ""
    #: Same key, same movement: writing it twice is refused by the database.
    key: str
    created_at: datetime = Field(default_factory=_now, index=True)


class Report(Owned, table=True):
    """The student says a review is wrong. Theirs to say: nobody checks it, so
    what it gives back has a limit per month (app/credits.py)."""

    #: The review: it is reported once.
    check_id: str = Field(primary_key=True)
    note: str = ""
    #: Whether the exercise may be used to measure and improve Write. Without it,
    #: `app.case` does not touch the review.
    share: bool = False
    created_at: datetime = Field(default_factory=_now)


class User(SQLModel, table=True):
    """Someone who may come in. Without a password: a code goes to the email."""

    id: str = Field(primary_key=True)
    #: Lower case, so it is found however it is typed.
    email: str = Field(index=True, unique=True)
    blocked: bool = False
    #: Credits each month; null for what the server gives everybody.
    monthly_credits: int | None = None
    #: Which version of the terms and the privacy notice they agreed to, and when.
    agreed_to: str = Field(default="", sa_column_kwargs={"server_default": ""})
    agreed_at: datetime | None = None
    created_at: datetime = Field(default_factory=_now)


class LoginCode(SQLModel, table=True):
    """A code sent by email. Hashed; good once, for a few minutes and a few tries."""

    id: str = Field(primary_key=True)
    user_id: str = Field(index=True)
    code_hash: str
    attempts: int = 0
    used: bool = False
    created_at: datetime = Field(default_factory=_now)
    expires_at: datetime


class AuthSession(SQLModel, table=True):
    """One device where an account is open. Deleting the row signs it out."""

    id: str = Field(primary_key=True)
    user_id: str = Field(index=True)
    token_hash: str = Field(index=True, unique=True)
    device: str
    created_at: datetime = Field(default_factory=_now)
    last_seen_at: datetime = Field(default_factory=_now)


_STEPS = TypeAdapter(list[Step])


def current_steps(check: Check) -> tuple[list[Step], list[str]]:
    """The steps as they stand now, and the ids of those the student corrected."""
    original = RecognitionResult.model_validate_json(check.steps_json).steps
    if not check.corrected_steps_json:
        return original, []
    steps = _STEPS.validate_json(check.corrected_steps_json)
    read = {s.id: s.latex for s in original}
    return steps, [s.id for s in steps if read.get(s.id) != s.latex]


def dump_steps(steps: list[Step]) -> str:
    return _STEPS.dump_json(steps).decode()


def make_engine(database_url: str) -> Engine:
    # FastAPI runs sync endpoints in a thread pool, so the SQLite connection
    # must be usable from more than the thread that opened it.
    # A paid request holds a connection and takes its credits on a second one: with
    # a limit, enough of them at once would wait for each other forever. The
    # thread pool already bounds how many there can be.
    # Thirty seconds is how long a write waits for another one before giving up.
    return create_engine(
        database_url, connect_args={"check_same_thread": False, "timeout": 30}, max_overflow=-1
    )


def migrate(database_url: str) -> None:
    """Bring the database to the latest schema. Safe to run on every start."""
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS_DIR))
    config.set_main_option("sqlalchemy.url", database_url)
    command.upgrade(config, "head")


def month_start(now: datetime | None = None) -> datetime:
    """First instant of the current calendar month, in UTC."""
    now = now or _now()
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def confirmations(session: Session, now: datetime | None = None) -> int:
    """Second readings this month, of whoever the session belongs to."""
    return session.exec(
        select(func.count())
        .select_from(UsageLog)
        .where(UsageLog.endpoint == CONFIRM, UsageLog.created_at >= month_start(now))
    ).one()


def month_spend(session: Session, now: datetime | None = None, everyone: bool = False) -> float:
    """Spend in USD for the current calendar month (UTC): of whoever the session
    belongs to, or of the whole server."""
    total = session.exec(
        select(func.coalesce(func.sum(UsageLog.cost_usd), 0.0)).where(
            UsageLog.created_at >= month_start(now)
        ),
        execution_options={"everyone": everyone},
    ).one()
    return float(total)
