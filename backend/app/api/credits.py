"""What is left, what each thing costs and where it went (phase 6)."""

# No "from __future__ import annotations": FastAPI resolves the endpoint
# annotations at runtime, and `Db` below is local to create_app().

from datetime import UTC, date, datetime

from fastapi import FastAPI
from pydantic import BaseModel
from sqlmodel import func, select

from app import credits
from app.db import CreditEntry

MAX_MOVEMENTS = 100


class Movement(BaseModel):
    #: monthly, gift, adjust or spent.
    kind: str
    amount: int
    #: What it was spent on: a key of `prices`.
    action: str
    note: str
    created_at: datetime


class Credits(BaseModel):
    total: int
    #: Of those, the ones that go away on `renews_on`.
    month: int
    monthly_credits: int
    renews_on: date
    spent_today: int
    daily_limit: int
    prices: dict[str, int]
    #: The latest, newest first.
    movements: list[Movement]


def add_credit_routes(app: FastAPI, Db, purse: credits.Purse) -> None:
    @app.get("/api/credits")
    def read_credits(db: Db) -> Credits:
        now = datetime.now(UTC)
        left = credits.balance(db, purse.settings, now)
        when = func.max(CreditEntry.created_at)
        # A call may take from both kinds of credits: to the student it is one.
        rows = db.exec(
            select(
                CreditEntry.kind,
                func.sum(CreditEntry.amount),
                func.max(CreditEntry.action),
                func.max(CreditEntry.note),
                when,
            )
            .where(CreditEntry.amount != 0, CreditEntry.kind != "held")
            .group_by(CreditEntry.key, CreditEntry.kind)
            .order_by(when.desc())
            .limit(MAX_MOVEMENTS)
        ).all()
        return Credits(
            total=left.total,
            month=left.month,
            monthly_credits=credits.allowance_of(db, purse.settings),
            renews_on=credits.next_month(now).date(),
            spent_today=credits.spent_today(db, now),
            daily_limit=purse.settings.daily_credits,
            prices=purse.prices,
            movements=[
                Movement(
                    kind=kind,
                    amount=amount,
                    action=action,
                    note=note,
                    created_at=at.replace(tzinfo=UTC),
                )
                for kind, amount, action, note, at in rows
            ],
        )
