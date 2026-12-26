"""Shapes shared by more than one group of endpoints."""

from collections.abc import Callable
from contextlib import AbstractContextManager

from pydantic import BaseModel
from sqlmodel import Session

#: Writes down what a call cost, given its usages; returns it in USD.
Charge = Callable[..., float]
#: (db, action, ref): the only way to reach the model from a route. See create_app().
Paying = Callable[[Session, str, str], AbstractContextManager[Charge]]


class UsageSummary(BaseModel):
    month_spend_usd: float
    budget_usd: float
    checks_this_month: int
    #: What is left, on a server with accounts; null on a personal one.
    credits: int | None = None
