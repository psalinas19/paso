"""Coming in and out (phase 6). Only registered on a server with accounts."""

# No "from __future__ import annotations": FastAPI resolves the endpoint
# annotations at runtime, and `Who` below is local to create_app().

import logging
import smtplib
import threading
from datetime import UTC, datetime

from fastapi import BackgroundTasks, FastAPI, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import Engine
from sqlmodel import Session, select

from app import accounts
from app.api.limits import Crowd
from app.config import Settings
from app.db import AuthSession, User
from app.mail import Mailer

log = logging.getLogger("write.accounts")


class AskCode(BaseModel):
    email: str = Field(max_length=300)


class SignIn(BaseModel):
    email: str = Field(max_length=300)
    code: str = Field(max_length=20)
    #: How the person will recognise it in the list: "iPad de Ana".
    device: str = Field(default="", max_length=200)


class SignedIn(BaseModel):
    #: The app keeps the notes of each account apart, by this.
    id: str
    token: str
    email: str
    #: Whether they agreed to the terms in force: without that, no review.
    agreed: bool


class Device(BaseModel):
    id: str
    name: str
    #: The one asking.
    current: bool
    last_seen_at: datetime


class Account(BaseModel):
    id: str
    email: str
    agreed: bool
    devices: list[Device]


#: In an hour, from one address: enough for a classroom behind the same one.
CODES_PER_ADDRESS = 60
ENTRIES_PER_ADDRESS = 200


class Agreement(BaseModel):
    #: The version of the texts they had in front of them.
    version: str = Field(max_length=40)
    adult: bool


class Goodbye(BaseModel):
    #: Typed again by whoever asks: this cannot be undone.
    email: str = Field(max_length=300)


def add_account_routes(
    app: FastAPI, Who, engine: Engine, mailer: Mailer | None, settings: Settings
) -> None:
    """`Who` is create_app()'s dependency: the live session of whoever asks."""
    # Counting the codes sent and adding one are a single step.
    issuing = threading.Lock()

    def send_code(email: str) -> None:
        with issuing, Session(engine) as db:
            code = accounts.issue_code(db, email)
        if code is None:
            return
        try:
            mailer(
                email,
                f"{code} es tu código de Write",
                f"Tu código para entrar a Write es:\n\n{code}\n\n"
                f"Vence en {accounts.CODE_MINUTES} minutos. Escríbelo en la app; nadie de "
                "Write te lo va a pedir.\n\nSi no fuiste tú, ignora este correo.\n",
            )
        except (OSError, smtplib.SMTPException):
            # Not the address: a log is read by more people than the database.
            log.exception("No se pudo enviar un código de acceso")

    codes, entries = Crowd(CODES_PER_ADDRESS), Crowd(ENTRIES_PER_ADDRESS)

    def not_too_often(crowd: Crowd, request: Request) -> None:
        named = settings.client_ip_header and request.headers.get(settings.client_ip_header)
        if not crowd.lets(named or (request.client.host if request.client else "")):
            raise HTTPException(429, "Demasiados intentos desde esta red. Espera un rato.")

    @app.post("/api/auth/code")
    def ask_code(body: AskCode, later: BackgroundTasks, request: Request) -> dict[str, bool]:
        """Send a code by email. The answer, and how long it takes, is the same
        whether or not the address has an account: this must not become a way to
        find out who uses Write."""
        if mailer is None:
            raise HTTPException(503, "Este servidor todavía no puede enviar correos.")
        try:
            email = accounts.clean_email(body.email)
        except accounts.AccountError as exc:
            raise HTTPException(422, str(exc)) from exc
        not_too_often(codes, request)
        later.add_task(send_code, email)
        return {"ok": True}

    @app.post("/api/auth/session")
    def sign_in(body: SignIn, request: Request) -> SignedIn:
        try:
            email = accounts.clean_email(body.email)
        except accounts.AccountError as exc:
            raise HTTPException(422, str(exc)) from exc
        not_too_often(entries, request)
        with Session(engine) as db:
            token = accounts.sign_in(db, email, body.code, body.device)
            if token is None:
                raise HTTPException(401, "Ese código no es válido o ya venció. Pide otro.")
            return SignedIn(
                id=accounts.find(db, email).id,
                token=token,
                email=email,
                agreed=accounts.agreed(db, accounts.find(db, email).id),
            )

    @app.delete("/api/auth/session")
    def sign_out(who: Who) -> dict[str, bool]:
        """Sign out of this device."""
        with Session(engine) as db:
            accounts.sign_out(db, who.user_id, who.id)
        return {"ok": True}

    @app.get("/api/account")
    def account(who: Who) -> Account:
        with Session(engine) as db:
            user = db.get(User, who.user_id)
            rows = db.exec(
                select(AuthSession)
                .where(AuthSession.user_id == who.user_id)
                .order_by(AuthSession.last_seen_at.desc())
            ).all()
            return Account(
                id=user.id,
                email=user.email,
                agreed=accounts.agreed(db, user.id),
                devices=[
                    Device(
                        id=row.id,
                        name=row.device,
                        current=row.id == who.id,
                        last_seen_at=row.last_seen_at.replace(tzinfo=UTC),
                    )
                    for row in rows
                ],
            )

    @app.post("/api/account/consent")
    def consent(who: Who, body: Agreement) -> dict[str, bool]:
        """They read how their work is used, are of age, and say yes."""
        if not body.adult:
            raise HTTPException(422, "Por ahora Write es solo para mayores de 18 años.")
        if body.version != accounts.TERMS:
            raise HTTPException(
                409, "Los términos cambiaron. Cierra la app, vuelve a abrirla y léelos otra vez."
            )
        with Session(engine) as db:
            accounts.agree(db, who.user_id)
        return {"ok": True}

    @app.post("/api/account/delete")
    def delete_account(who: Who, body: Goodbye) -> dict[str, bool]:
        """Everything of this account, for good. A POST, because it carries a body."""
        with Session(engine) as db:
            user = db.get(User, who.user_id)
            if body.email.strip().lower() != user.email:
                raise HTTPException(422, "Ese no es el correo de esta cuenta. No se borró nada.")
            accounts.delete_account(db, user, settings)
        return {"ok": True}

    @app.delete("/api/account/devices/{device_id}")
    def close_device(who: Who, device_id: str) -> dict[str, bool]:
        """Sign out of another device: the lost iPad."""
        with Session(engine) as db:
            if not accounts.sign_out(db, who.user_id, device_id):
                raise HTTPException(404, "Ese dispositivo ya no tiene la sesión abierta.")
        return {"ok": True}
