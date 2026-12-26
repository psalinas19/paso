"""Whose data it is (phase 6): the one place that decides.

Every table that holds something of a person inherits `Owned`, and the API only
opens `OwnedSession`s. Such a session adds "and it is yours" to every query by
itself and signs every new row, so an endpoint that forgets about owners shows
nothing of anybody else: what is not yours simply is not there.

Two things live outside the ORM and take the owner by hand: the full-text index
(app/search.py) and the files, which go in a folder per person (`folder_for`).
"""

from __future__ import annotations

import contextlib
import re
from pathlib import Path

from sqlalchemy import Engine, event, select
from sqlalchemy.orm import ORMExecuteState, with_loader_criteria
from sqlmodel import Field, Session, SQLModel

#: Whoever runs a personal server: the only person there, and the owner of
#: everything written before there were accounts.
OWNER = "owner"
#: Whose the cost of a deleted account is: the month's limit still counts it.
GONE = "gone"
#: The folders of the data directory that hold files of a person.
KINDS = ("images", "notebooks", "assets")
USER_ID = re.compile(r"^[0-9a-f]{32}$")


class Owned(SQLModel):
    owner_id: str = Field(default=OWNER, index=True, sa_column_kwargs={"server_default": OWNER})


class OwnedSession(Session):
    """A session that belongs to one person: it neither reads nor writes for another."""

    def __init__(self, engine: Engine, owner: str):
        super().__init__(engine, info={"owner": owner})


def owner_of(db: Session) -> str:
    return db.info["owner"]


@event.listens_for(OwnedSession, "do_orm_execute")
def _only_mine(state: ORMExecuteState) -> None:
    # A column load completes a row this session already holds.
    if state.is_column_load or state.execution_options.get("everyone"):
        return
    owner = owner_of(state.session)
    # Table by table: SQLAlchemy cannot take the criterion from a base class
    # that is not a table itself. Those a query does not use change nothing.
    state.statement = state.statement.options(
        *(
            with_loader_criteria(table, table.owner_id == owner, include_aliases=True)
            for table in Owned.__subclasses__()
        )
    )


@event.listens_for(OwnedSession, "before_flush")
def _sign(db: OwnedSession, _context, _instances) -> None:
    owner = owner_of(db)
    for row in db.new:
        if isinstance(row, Owned):
            row.owner_id = owner
    for row in (*db.dirty, *db.deleted):
        if isinstance(row, Owned) and row.owner_id != owner:
            raise PermissionError("A row of another person reached this session.")


def taken(db: Session, model: type[Owned], row_id: str) -> bool:
    """Whether somebody else already uses this id. Ids are minted by the app at
    random, so this only happens when someone tries another person's on purpose."""
    statement = select(model.owner_id).where(model.id == row_id)
    found = db.execute(statement, execution_options={"everyone": True}).scalar()
    return found is not None and found != owner_of(db)


def bytes_of(data_dir: Path, owner: str) -> int:
    """Everything one account keeps on the disk."""
    total = 0
    for kind in KINDS:
        for file in folder_for(data_dir / kind, owner).rglob("*"):
            # Another request may be swapping one in at this very moment.
            with contextlib.suppress(FileNotFoundError):
                if file.is_file():
                    total += file.stat().st_size
    return total


def folder_for(base: Path, owner: str) -> Path:
    """Where the files of one person go. A personal server keeps the layout it always had."""
    if owner == OWNER:
        return base
    if not USER_ID.fullmatch(owner):
        raise ValueError("Not the id of an account.")
    folder = base / owner
    folder.mkdir(parents=True, exist_ok=True)
    return folder
