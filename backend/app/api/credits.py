"""What is left, what each thing costs and where it went (phase 6)."""

# No "from __future__ import annotations": FastAPI resolves the endpoint
# annotations at runtime, and `Db` below is local to create_app().

from datetime import UTC, date, datetime

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from sqlmodel import func, select

from app import credits
from app.db import Check, CreditEntry, Report

MAX_MOVEMENTS = 100


class Movement(BaseModel):
    #: monthly, gift, adjust, refund or spent.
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


class ReportIn(BaseModel):
    note: str = Field(default="", max_length=500)
    #: May the exercise be used to improve Write?
    share: bool = False


class Reported(BaseModel):
    #: Credits given back by this call, and what is left now.
    refunded: int
    credits: int


def add_credit_routes(app: FastAPI, Db, purse: credits.Purse, alone: list) -> None:
    """`alone`: create_app()'s dependencies for one request at a time per review."""

    @app.post("/api/checks/{check_id}/report", dependencies=alone)
    def report(db: Db, check_id: str, body: ReportIn) -> Reported:
        """ "This review is wrong": gives back what it cost, once, within a monthly limit."""
        if db.get(Check, check_id) is None:
            raise HTTPException(404, "No existe esa revisión en el backend.")
        row = db.get(Report, check_id) or Report(check_id=check_id)
        row.note, row.share = body.note.strip(), body.share
        db.add(row)
        refunded = purse.refund(db, check_id)
        return Reported(refunded=refunded, credits=credits.balance(db, purse.settings).total)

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
