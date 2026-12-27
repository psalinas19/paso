"""Accounts: who may come in, with a code by email, on which devices (phase 6).

Codes and session tokens are kept as hashes only: reading the database does not
let anyone in. A code is six digits, so what protects it is how little can be
tried: ten minutes, five attempts, and few codes per day.

    python -m app.accounts invite ana@example.com ...
    python -m app.accounts list
    python -m app.accounts code ana@example.com      # when the email does not arrive
    python -m app.accounts signout ana@example.com   # on every device
    python -m app.accounts block | unblock ana@example.com
    python -m app.accounts give ana@example.com 50 --note "Gracias por probar"
    python -m app.accounts plan ana@example.com 300  # credits every month; "normal" goes back
    python -m app.accounts usage                     # what each action and each person costs
    python -m app.accounts ready                     # is anything missing before inviting?
    python -m app.accounts mail me@example.com       # does the email arrive?
"""

from __future__ import annotations

import argparse
import hashlib
import logging
import re
import secrets
import shutil
import smtplib
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import Engine, delete, update
from sqlmodel import Session, func, select

from app import credits
from app.backup import accounts_erased, note_erased, read_status
from app.config import Settings, get_settings
from app.db import AuthSession, Check, LoginCode, Report, UsageLog, User, make_engine, month_spend
from app.mail import smtp_mailer
from app.ownership import GONE, KINDS, Owned, OwnedSession, folder_for
from app.search import drop_index

log = logging.getLogger("write.accounts")

#: The version of the terms and the privacy notice in force: the date they carry
#: in the app (frontend/src/account/legal). Changing it asks everybody again.
TERMS = "2026-12-26"
#: How long the privacy notice says a backup keeps what someone deleted.
PROMISED_DAYS = 30
#: Said instead of a review to whoever has not agreed yet. The app shows them the texts.
CONSENT_FIRST = "Antes de tu primera revisión hay que leer y aceptar cómo se usan tus datos."
CODE_MINUTES = 10
CODE_ATTEMPTS = 5
#: Asking again sooner than this sends nothing: the first email is on its way.
CODE_EVERY = timedelta(seconds=50)
CODES_PER_HOUR = 5
CODES_PER_DAY = 10
#: A device nobody has used for this long has to come in again.
SESSION_DAYS = 180
#: The notebook asks every few seconds; writing down each time would be a waste.
SEEN_EVERY = timedelta(hours=1)
MAX_DEVICE_CHARS = 60
EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$")


class AccountError(RuntimeError):
    """The message is in Spanish and meant for a person."""


def clean_email(value: str) -> str:
    email = value.strip().lower()
    if len(email) > 254 or not EMAIL.fullmatch(email):
        raise AccountError("Ese correo no parece válido.")
    return email


def _hash(*parts: str) -> str:
    return hashlib.sha256(":".join(parts).encode()).hexdigest()


def _aware(moment: datetime) -> datetime:
    # SQLite hands the time back without its zone; it was stored in UTC.
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def find(db: Session, email: str) -> User | None:
    return db.exec(select(User).where(User.email == email)).first()


def invite(db: Session, email: str) -> bool:
    """Let someone in. False when they already were."""
    email = clean_email(email)
    if find(db, email):
        return False
    db.add(User(id=secrets.token_hex(16), email=email))
    db.commit()
    return True


def issue_code(
    db: Session, email: str, now: datetime | None = None, limited: bool = True
) -> str | None:
    """A fresh code for an account; None when there is no such account, it is
    blocked, or it asked for too many. The caller must not say which."""
    now = now or datetime.now(UTC)
    user = find(db, email)
    if user is None or user.blocked:
        return None
    db.execute(delete(LoginCode).where(LoginCode.created_at < now - timedelta(days=1)))
    rows = db.exec(select(LoginCode).where(LoginCode.user_id == user.id)).all()
    made = [_aware(row.created_at) for row in rows]
    if limited and (
        len(made) >= CODES_PER_DAY
        or sum(at > now - timedelta(hours=1) for at in made) >= CODES_PER_HOUR
        # One still good is on its way. Used already, whoever asks went out and is coming back.
        or any(_aware(row.created_at) > now - CODE_EVERY for row in rows if not row.used)
    ):
        db.commit()
        return None
    code = f"{secrets.randbelow(10**6):06d}"
    row_id = secrets.token_hex(16)
    db.add(
        LoginCode(
            id=row_id,
            user_id=user.id,
            code_hash=_hash(row_id, code),
            created_at=now,
            expires_at=now + timedelta(minutes=CODE_MINUTES),
        )
    )
    db.commit()
    return code


def sign_in(
    db: Session, email: str, code: str, device: str = "", now: datetime | None = None
) -> str | None:
    """Trade a code for this device's token; None when the code is not good."""
    now = now or datetime.now(UTC)
    user = find(db, email)
    if user is None or user.blocked:
        return None
    # Only the newest code counts.
    row = db.exec(
        select(LoginCode).where(LoginCode.user_id == user.id).order_by(LoginCode.created_at.desc())
    ).first()
    if row is None or row.used or _aware(row.expires_at) <= now:
        return None
    # Counted, and saved, before looking: guesses sent all at once cannot share an attempt.
    counted = db.execute(
        update(LoginCode)
        .where(LoginCode.id == row.id, LoginCode.attempts < CODE_ATTEMPTS)
        .values(attempts=LoginCode.attempts + 1)
    )
    db.commit()
    if counted.rowcount != 1:
        return None
    if not secrets.compare_digest(_hash(row.id, code.strip()), row.code_hash):
        return None
    spent = db.execute(
        update(LoginCode)
        .where(LoginCode.id == row.id, LoginCode.used == False)  # noqa: E712
        .values(used=True)
    )
    if spent.rowcount != 1:
        db.rollback()
        return None  # the same code, twice at the same time
    # Letters and digits only, like the personal token.
    token = secrets.token_hex(32)
    db.add(
        AuthSession(
            id=secrets.token_hex(16),
            user_id=user.id,
            token_hash=_hash(token),
            device=" ".join(device.split())[:MAX_DEVICE_CHARS] or "Dispositivo",
            created_at=now,
            last_seen_at=now,
        )
    )
    db.commit()
    return token


def session_for(engine: Engine, token: str, now: datetime | None = None) -> AuthSession | None:
    """The live session a token belongs to, or None."""
    if not token:
        return None
    now = now or datetime.now(UTC)
    with Session(engine, expire_on_commit=False) as db:
        row = db.exec(
            select(AuthSession)
            .join(User, User.id == AuthSession.user_id)
            .where(AuthSession.token_hash == _hash(token), User.blocked == False)  # noqa: E712
        ).first()
        if row is None or _aware(row.last_seen_at) < now - timedelta(days=SESSION_DAYS):
            return None
        if _aware(row.last_seen_at) < now - SEEN_EVERY:
            row.last_seen_at = now
            db.add(row)
            db.commit()
        return row


def sign_out(db: Session, user_id: str, session_id: str | None = None) -> int:
    """Close one device of an account, or all of them. Returns how many."""
    statement = delete(AuthSession).where(AuthSession.user_id == user_id)
    if session_id is not None:
        statement = statement.where(AuthSession.id == session_id)
    closed = db.execute(statement).rowcount
    db.commit()
    return closed


def agreed(db: Session, user_id: str) -> bool:
    user = db.get(User, user_id)
    return user is not None and user.agreed_to == TERMS


def agree(db: Session, user_id: str, now: datetime | None = None) -> None:
    user = db.get(User, user_id)
    user.agreed_to, user.agreed_at = TERMS, now or datetime.now(UTC)
    db.add(user)
    db.commit()


def erase_again(engine: Engine, settings: Settings) -> int:
    """Delete once more the accounts that a restored backup brought back."""
    with Session(engine) as db:
        back = [user for i in accounts_erased(settings) if (user := db.get(User, i))]
        for user in back:
            delete_account(db, user, settings)
    return len(back)


def delete_account(db: Session, user: User, settings: Settings) -> None:
    """Every row and every file of an account. The backups still hold it until they expire."""
    who = user.id
    # First: if this stops half way, the next start finishes it.
    note_erased(settings, who)
    # Overwrite what is deleted: SQLite only marks it as free space.
    db.connection().exec_driver_sql("PRAGMA secure_delete = ON")
    # What it cost stays, without saying whose it was: the month's limit counts it.
    db.execute(update(UsageLog).where(UsageLog.owner_id == who).values(owner_id=GONE))
    drop_index(db, who)
    for table in Owned.__subclasses__():
        db.execute(delete(table).where(table.owner_id == who))
    for table in (LoginCode, AuthSession):
        db.execute(delete(table).where(table.user_id == who))
    db.delete(user)
    db.commit()
    for kind in KINDS:
        folder = folder_for(settings.data_dir / kind, who)
        shutil.rmtree(folder, ignore_errors=True)
        if folder.exists():
            log.error("some files of a deleted account are still in %s", folder)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m app.accounts", description="Cuentas de Write: quién puede entrar."
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("invite", help="deja entrar a alguien").add_argument("email", nargs="+")
    commands.add_parser("list", help="quién tiene cuenta")
    for name, what in (
        ("code", "da un código para entrar, por si el correo no llega"),
        ("signout", "cierra la sesión en todos sus dispositivos"),
        ("block", "le quita el acceso; no borra nada"),
        ("unblock", "se lo devuelve"),
        ("delete", "BORRA la cuenta con todo lo suyo; no se puede deshacer"),
    ):
        commands.add_parser(name, help=what).add_argument("email")
    giving = commands.add_parser("give", help="le da créditos que no vencen")
    giving.add_argument("email")
    giving.add_argument("amount", type=int, help="negativo para corregir un error")
    giving.add_argument("--note", default="", help="lo que verá en sus movimientos")
    planning = commands.add_parser("plan", help="cuántos créditos recibe cada mes")
    planning.add_argument("email")
    planning.add_argument("amount", help="un número, o «normal» para lo que recibe todo el mundo")
    commands.add_parser("reports", help="revisiones que sus dueños dicen que están mal")
    commands.add_parser("ready", help="revisa que el servidor esté listo para invitar a alguien")
    commands.add_parser("mail", help="manda un correo de prueba").add_argument("email")
    commands.add_parser("usage", help="lo que cuesta de verdad cada acción y cada persona")
    args = parser.parse_args(argv)
    settings = get_settings()
    url = settings.resolved_database_url
    if url.startswith("sqlite:///") and not Path(url.removeprefix("sqlite:///")).exists():
        # Made here it could belong to the wrong user of the system, and the API
        # would not be able to write to it.
        print("Todavía no hay base de datos: arranca el servidor una vez.", file=sys.stderr)
        return 1
    if args.command == "ready":
        return _ready(settings)
    engine = make_engine(url)
    try:
        with Session(engine) as db:
            return _run(db, args, settings)
    except AccountError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    finally:
        engine.dispose()


def _amount(text: str) -> int:
    if not text.isdecimal() or int(text) > credits.MAX_GIFT:
        raise AccountError(f"Escribe un número entre 0 y {credits.MAX_GIFT}, o «normal».")
    return int(text)


def _usage(db: Session, settings: Settings) -> None:
    """In dollars, over everything recorded: what the prices have to cover."""
    price = credits.prices(settings)
    rows = db.exec(
        select(
            UsageLog.endpoint,
            func.count(),
            func.avg(UsageLog.cost_usd),
            func.max(UsageLog.cost_usd),
        )
        .group_by(UsageLog.endpoint)
        .order_by(UsageLog.endpoint)
    ).all()
    print("Acción      llamadas   promedio USD   máximo USD   precio")
    for action, count, average, most in rows:
        cost = f"{average:>14.4f}{most:>13.4f}"
        print(f"{action:<10}{count:>10}{cost}{price.get(action, '-'):>9}")
    if not rows:
        print("(todavía no se ha usado la IA)")
    if any(action == "solve" for action, *_ in rows):
        print("«solve» puede hacer más de una llamada por solución.")
    users = db.exec(select(User).order_by(User.created_at)).all()
    if users:
        print("\nEste mes, por persona:")
    for user in users:
        with OwnedSession(db.get_bind(), user.id) as own:
            left, spent = credits.balance(own, settings), month_spend(own)
        print(f"{user.email}  ·  le quedan {left.total}  ·  costó {spent:.2f} USD")


def _ready(settings: Settings) -> int:
    """What would go wrong with people in, looked at before inviting them."""
    kept = settings.backup_keep_days + 7 * settings.backup_keep_weeks
    kept += 31 * settings.backup_keep_months
    last = read_status(settings)
    hosts = [origin for origin in settings.origins if "localhost" in origin and "://" in origin]
    models = (
        settings.anthropic_model,
        settings.anthropic_model_chat,
        settings.anthropic_model_confirm,
    )
    checks = [
        (settings.accounts_enabled, "Cuentas encendidas", "falta ACCOUNTS_ENABLED=true"),
        (bool(settings.anthropic_api_key), "Clave de Anthropic", "falta ANTHROPIC_API_KEY"),
        (
            "/" not in "".join(models),
            "El modelo es el que dice el aviso de privacidad",
            "el aviso dice Anthropic: usa un modelo suyo o cambia el aviso",
        ),
        (smtp_mailer(settings), "Servicio de correo", "faltan SMTP_HOST y MAIL_FROM"),
        (settings.backup_enabled, "Respaldo diario", "falta BACKUP_ENABLED=true"),
        (settings.backup_remote, "Copia fuera del servidor", "falta BACKUP_REMOTE"),
        (
            last.get("ok") and last.get("remote"),
            "El último respaldo salió bien y está fuera",
            f"haz uno con «respaldo create». {last.get('detail', '')}".strip(),
        ),
        (
            # One day less: old copies are thrown away once a day.
            kept < PROMISED_DAYS,
            f"Los respaldos duran {kept} días",
            f"duran {kept} y el aviso promete {PROMISED_DAYS}: baja BACKUP_KEEP_*",
        ),
        (settings.storage_mb, "Espacio máximo por cuenta", "STORAGE_MB está sin límite"),
        (
            not [h for h in hosts if not h.startswith("capacitor:")],
            "Solo la app puede conectarse",
            "quita los localhost de ALLOWED_ORIGINS",
        ),
    ]
    for good, what, fix in checks:
        print(f"  bien   {what}" if good else f"  FALTA  {what}: {fix}")
    missing = sum(not good for good, *_ in checks)
    print("Listo para invitar." if not missing else f"Todavía no invites a nadie: {missing} cosas.")
    if smtp_mailer(settings):
        print("Prueba también el correo: cuentas mail <tu correo>")
    return 1 if missing else 0


def _mail(settings: Settings, email: str) -> None:
    send = smtp_mailer(settings)
    if send is None:
        raise AccountError("Faltan SMTP_HOST y MAIL_FROM.")
    try:
        send(email, "Prueba de Write", "Si lees esto, Write ya puede mandar códigos.\n")
    except (OSError, smtplib.SMTPException) as exc:
        raise AccountError(f"No se pudo mandar: {exc}") from exc
    print("Enviado. Revisa que llegue, también en el correo no deseado.")


def _reports(db: Session) -> None:
    rows = db.exec(
        select(Report, Check)
        .join(Check, Check.id == Report.check_id)
        .order_by(Report.created_at.desc())
    ).all()
    for report, check in rows:
        # Without permission it counts, and that is all that is said of it.
        what = f"{check.id[:8]}  {report.note}".rstrip() if report.share else "(sin permiso)"
        print(f"{report.created_at:%Y-%m-%d}  {check.subject:<10}  {what}")
    print(f"{len(rows)} en total. Para convertir una en caso: python -m app.case new <revisión>")


def _run(db: Session, args: argparse.Namespace, settings: Settings) -> int:
    if args.command == "usage":
        _usage(db, settings)
        return 0
    if args.command == "mail":
        _mail(settings, clean_email(args.email))
        return 0
    if args.command == "reports":
        _reports(db)
        return 0
    if args.command == "invite":
        for email in [clean_email(e) for e in args.email]:
            print(f"{email}: " + ("ya puede entrar." if invite(db, email) else "ya tenía cuenta."))
        return 0
    if args.command == "list":
        devices = dict(
            db.exec(select(AuthSession.user_id, func.count()).group_by(AuthSession.user_id)).all()
        )
        users = db.exec(select(User).order_by(User.created_at)).all()
        for user in users:
            state = "bloqueada" if user.blocked else f"{devices.get(user.id, 0)} dispositivo(s)"
            print(f"{user.email}  ·  {state}")
        if not users:
            print("No hay cuentas. Crea la primera con: python -m app.accounts invite <correo>")
        return 0
    user = find(db, clean_email(args.email))
    if user is None:
        raise AccountError("Ese correo no tiene cuenta.")
    if args.command == "code":
        code = issue_code(db, user.email, limited=False)
        if code is None:
            raise AccountError("Esa cuenta está bloqueada.")
        print(f"Código: {code}  (vence en {CODE_MINUTES} minutos)")
    elif args.command == "delete":
        if input(f"Escribe {user.email} para borrarla: ").strip().lower() != user.email:
            raise AccountError("No se borró nada.")
        delete_account(db, user, settings)
        print("Borrada. Los respaldos conservan una copia hasta que venzan.")
    elif args.command in ("give", "plan"):
        with OwnedSession(db.get_bind(), user.id) as own:
            if args.command == "give":
                if not 0 < abs(args.amount) <= credits.MAX_GIFT:
                    raise AccountError(f"Da entre 1 y {credits.MAX_GIFT} créditos.")
                credits.give(own, args.amount, args.note.strip()[:200])
            else:
                normal = args.amount == "normal"
                credits.set_allowance(own, settings, None if normal else _amount(args.amount))
                print(f"Recibe {credits.allowance_of(own, settings)} créditos al mes.")
            print(f"Le quedan {credits.balance(own, settings).total}.")
    elif args.command == "signout":
        print(f"Cerré {sign_out(db, user.id)} sesión(es).")
    else:
        user.blocked = args.command == "block"
        db.add(user)
        db.commit()
        print("Bloqueada: ya no puede entrar." if user.blocked else "Ya puede entrar otra vez.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
