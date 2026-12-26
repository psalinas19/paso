"""Credits: what each person may ask of the model, and what they have left (phase 6).

The balance is never stored. It is the sum of a ledger (`CreditEntry`), so it
cannot disagree with its own history. Every entry sits in a bucket: a month
("2026-12"), whose credits stop counting when the month ends, or "" for the ones
that never expire. The month's are spent first.

A paid call takes its price BEFORE asking the model (an entry `held`), so two
requests at once cannot spend the same credits. If the call works the entry
becomes `spent`, in the same transaction that keeps its result; if it does not,
it becomes `failed` and weighs nothing.

One process serves the API, so a lock is enough to make "look, then take" a
single step. More than one worker would need that step inside the database.
"""

from __future__ import annotations

import threading
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone

from sqlalchemy import Engine, update
from sqlmodel import Session, func, select

from app.config import Settings
from app.db import CreditEntry, User
from app.ownership import OwnedSession, owner_of

#: Credits per action. PROVISIONAL: to be set from what each action really costs
#: (`python -m app.accounts usage`). A server overrides them with CREDIT_PRICES.
PRICES = {
    "check": 5,
    "plot": 3,
    "correct": 1,
    "hint": 2,
    "explain": 3,
    "solve": 5,
    "chat": 1,
    "practice": 5,
}
#: Central Mexico, which has had no daylight saving since 2022: a day and a month
#: end when they end for the student, not at six in the evening.
LOCAL = timezone(timedelta(hours=-6))
#: A call that did not work is not charged, but it may have cost us: whoever
#: piles them up has to stop for the day.
FAILURES_PER_DAY = 20
#: No call lasts this long. A hold still here belongs to one that died.
HOLD_LIFE = timedelta(minutes=30)
MAX_GIFT = 100_000
MONTHS = [
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre",
]


class NotEnough(RuntimeError):
    """Nothing was spent. The message is in Spanish and meant for the student."""


def prices(settings: Settings) -> dict[str, int]:
    unknown = set(settings.credit_prices) - set(PRICES)
    if unknown or any(price < 0 for price in settings.credit_prices.values()):
        raise ValueError(f"CREDIT_PRICES: revisa {sorted(unknown) or 'los precios negativos'}.")
    return PRICES | settings.credit_prices


def month_of(now: datetime) -> str:
    return now.astimezone(LOCAL).strftime("%Y-%m")


def next_month(now: datetime) -> datetime:
    """When this month's credits are renewed."""
    here = now.astimezone(LOCAL)
    year, month = (here.year + 1, 1) if here.month == 12 else (here.year, here.month + 1)
    return datetime(year, month, 1, tzinfo=LOCAL)


def month_start(now: datetime) -> datetime:
    here = now.astimezone(LOCAL).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return here.astimezone(UTC)


def day_start(now: datetime) -> datetime:
    here = now.astimezone(LOCAL).replace(hour=0, minute=0, second=0, microsecond=0)
    return here.astimezone(UTC)


@dataclass(frozen=True)
class Balance:
    #: Left of this month's, and of the ones that do not expire.
    month: int
    kept: int

    @property
    def total(self) -> int:
        return self.month + self.kept


def allowance_of(db: Session, settings: Settings) -> int:
    """Credits this account gets every month."""
    user = db.get(User, owner_of(db))
    own = user.monthly_credits if user else 0
    return settings.monthly_credits if own is None else own


def _month_key(month: str) -> str:
    return f"month:{month}"


def _has_month(db: Session, month: str) -> bool:
    found = select(CreditEntry.id).where(CreditEntry.key == _month_key(month))
    return db.exec(found).first() is not None


def balance(db: Session, settings: Settings, now: datetime | None = None) -> Balance:
    """What the owner of this session has left. Reading it changes nothing."""
    month = month_of(now or datetime.now(UTC))
    sums = dict(
        db.exec(
            select(CreditEntry.bucket, func.sum(CreditEntry.amount))
            .where(CreditEntry.bucket.in_((month, "")))
            .group_by(CreditEntry.bucket)
        ).all()
    )
    this_month = sums.get(month, 0)
    if not _has_month(db, month):
        this_month += allowance_of(db, settings)  # theirs, though not written down yet
    # Lowering an allowance half way must not eat into the ones that do not expire.
    return Balance(month=max(0, this_month), kept=max(0, sums.get("", 0)))


def spent_today(db: Session, now: datetime | None = None) -> int:
    since = day_start(now or datetime.now(UTC))
    total = db.exec(
        select(func.coalesce(func.sum(CreditEntry.amount), 0)).where(
            CreditEntry.kind.in_(("held", "spent")), CreditEntry.created_at >= since
        )
    ).one()
    return -total


def _open_month(db: Session, settings: Settings, now: datetime) -> None:
    """Write down this month's allowance, once."""
    month = month_of(now)
    if not _has_month(db, month):
        amount = allowance_of(db, settings)
        db.add(
            CreditEntry(
                kind="monthly", bucket=month, amount=amount, key=_month_key(month), created_at=now
            )
        )
        db.flush()


def give(db: Session, amount: int, note: str = "", now: datetime | None = None) -> None:
    """Credits that do not expire, or a correction of ours when negative."""
    db.add(
        CreditEntry(
            kind="gift",
            amount=amount,
            note=note,
            key=uuid.uuid4().hex,
            created_at=now or datetime.now(UTC),
        )
    )
    db.commit()


def set_allowance(
    db: Session, settings: Settings, amount: int | None, now: datetime | None = None
) -> None:
    """Change what an account gets every month, starting with this one."""
    now = now or datetime.now(UTC)
    before = allowance_of(db, settings)
    user = db.get(User, owner_of(db))
    user.monthly_credits = amount
    db.add(user)
    db.flush()
    difference = allowance_of(db, settings) - before
    if difference and _has_month(db, month_of(now)):
        db.add(
            CreditEntry(
                kind="adjust",
                bucket=month_of(now),
                amount=difference,
                key=uuid.uuid4().hex,
                created_at=now,
            )
        )
    db.commit()


def _close(db: Session, key: str, kind: str, **values) -> int:
    """Turn what a call held into what became of it. Does nothing the second time."""
    return db.execute(
        update(CreditEntry)
        .where(CreditEntry.key == key, CreditEntry.kind == "held")
        .values(kind=kind, **values)
    ).rowcount


def forget_dead_holds(db: Session, now: datetime | None = None, all_of_them: bool = False) -> None:
    """Give back what was held by calls that never came to an end. Does not commit."""
    statement = update(CreditEntry).where(CreditEntry.kind == "held")
    if not all_of_them:
        old = (now or datetime.now(UTC)) - HOLD_LIFE
        statement = statement.where(CreditEntry.created_at < old)
    db.execute(statement.values(kind="failed", amount=0))


class Purse:
    """Takes and gives back credits. One per server."""

    def __init__(self, engine: Engine, settings: Settings):
        self.engine, self.settings = engine, settings
        self.prices = prices(settings)
        self._taking = threading.Lock()
        with Session(engine) as db:
            # The server just started: no call can be under way.
            forget_dead_holds(db, all_of_them=True)
            db.commit()

    def hold(self, owner: str, action: str, ref: str = "", now: datetime | None = None) -> str:
        """Take the price of an action, or raise NotEnough. Returns the key to close it with."""
        now = now or datetime.now(UTC)
        price = self.prices[action]
        with self._taking, OwnedSession(self.engine, owner) as db:
            forget_dead_holds(db, now)
            _open_month(db, self.settings, now)
            db.commit()
            left = balance(db, self.settings, now)
            if left.total < price:
                more = next_month(now)
                renewed = f" Se renuevan el 1 de {MONTHS[more.month - 1]}."
                raise NotEnough(
                    f"No te alcanzan los créditos: esto cuesta {price} y te quedan {left.total}."
                    + (renewed if allowance_of(db, self.settings) else "")
                )
            limit = self.settings.daily_credits
            if spent_today(db, now) + price > limit:
                raise NotEnough(f"Llegaste al máximo de {limit} créditos por día. Mañana sigues.")
            failures = db.exec(
                select(func.count(func.distinct(CreditEntry.key))).where(
                    CreditEntry.kind == "failed", CreditEntry.created_at >= day_start(now)
                )
            ).one()
            if failures >= FAILURES_PER_DAY:
                raise NotEnough(
                    "Hoy fallaron muchas de tus peticiones. No se te cobraron; intenta mañana."
                )
            key = uuid.uuid4().hex
            from_month = min(left.month, price)
            parts = [(month_of(now), from_month), ("", price - from_month)]
            for bucket, part in parts:
                if part or (price == 0 and bucket == ""):
                    db.add(
                        CreditEntry(
                            kind="held",
                            bucket=bucket,
                            amount=-part,
                            action=action,
                            ref=ref,
                            key=key,
                            created_at=now,
                        )
                    )
            db.commit()
            return key

    def spend(self, db: Session, key: str) -> None:
        """The call worked. In the caller's transaction: its result and its price
        are kept together, or neither is."""
        _close(db, key, "spent")

    def let_go(self, db: Session, key: str) -> None:
        """It turned out not to need the model. Also in the caller's transaction."""
        _close(db, key, "unused", amount=0)

    def give_back(self, owner: str, key: str, failed: bool) -> None:
        """It did not. `failed`: the model was asked, so it counts against the day's failures."""
        with OwnedSession(self.engine, owner) as db:
            _close(db, key, "failed" if failed else "unused", amount=0)
            db.commit()

    def refund(self, db: Session, check_id: str, now: datetime | None = None) -> int:
        """Give back what a review cost, helps included, and commit. The student
        says it is wrong and is believed, so there is a limit per month. Once per
        review. Returns how many credits went back."""
        now = now or datetime.now(UTC)
        with self._taking:
            key = f"refund:{check_id}"
            _open_month(db, self.settings, now)
            back = 0
            if db.exec(select(CreditEntry.id).where(CreditEntry.key == key)).first() is None:
                spent = dict(
                    db.exec(
                        select(CreditEntry.bucket == "", -func.sum(CreditEntry.amount))
                        .where(CreditEntry.ref == check_id, CreditEntry.kind == "spent")
                        .group_by(CreditEntry.bucket == "")
                    ).all()
                )
                already = db.exec(
                    select(func.coalesce(func.sum(CreditEntry.amount), 0)).where(
                        CreditEntry.kind == "refund",
                        CreditEntry.created_at >= month_start(now),
                    )
                ).one()
                room = max(0, self.settings.refund_credits - already)
                kept = min(spent.get(True, 0), room)
                # Those of a month that is over would be worth nothing: into this one.
                month = min(spent.get(False, 0), room - kept)
                for bucket, amount in (("", kept), (month_of(now), month)):
                    if amount:
                        db.add(
                            CreditEntry(
                                kind="refund",
                                bucket=bucket,
                                amount=amount,
                                ref=check_id,
                                key=key,
                                created_at=now,
                            )
                        )
                back = kept + month
            db.commit()
            return back
