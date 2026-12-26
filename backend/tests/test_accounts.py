"""A server with accounts (phase 6): coming in, and nobody seeing anybody else's.

The heart of it is `test_no_route_reaches_what_belongs_to_another_account`: it
walks EVERY route with two accounts, and a route missing from its table fails
the suite. A new endpoint is not finished until it is in there.
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, select

from app import accounts
from app.api.main import create_app
from app.db import (
    AuthSession,
    ChatMessage,
    Check,
    LoginCode,
    NotebookBackup,
    UsageLog,
    User,
    make_engine,
    month_spend,
)
from app.ownership import OWNER, Owned, OwnedSession, folder_for
from tests.conftest import mkstep
from tests.test_api import NOTEBOOK, FakeProvider, K, R, exported, png

ANA, BETO = "ana@example.com", "beto@example.com"
#: Written in everything Ana has. It must never be in an answer to Beto.
SECRET = "SECRETODEANA"
REQUEST = "aaaaaaaabbbbccccddddeeeeeeeeeeee"
ROUND = "ffffffffbbbbccccddddeeeeeeeeeeee"
PICTURE = f"9{NOTEBOOK[1:]}"

#: Open to anyone: whoever has not come in yet has nothing to show.
OPEN = {("GET", "/api/ping"), ("POST", "/api/auth/code"), ("POST", "/api/auth/session")}


@pytest.fixture
def settings(tmp_path):
    from app.config import Settings

    return Settings(
        anthropic_api_key="test",
        app_token="the-personal-token",
        accounts_enabled=True,
        data_dir=tmp_path / "data",
        monthly_budget_usd=100.0,
        recognition_cache_enabled=True,
    )


@pytest.fixture
def provider():
    fake = FakeProvider()
    lines = [("s1", "2*x + 4, 10", R.GIVEN), ("s2", "2*x, 6", R.EQUIVALENT), ("s3", "x, 4", None)]
    fake.page = [
        mkstep(
            step_id,
            f"Eq({text})",
            K.EQUATION,
            relation or R.EQUIVALENT,
            () if relation is R.GIVEN else (f"s{int(step_id[1]) - 1}",),
            latex=f"{SECRET} {step_id}",
        )
        for step_id, text, relation in lines
    ]
    fake.exercises = [(n, f"{SECRET}: {text}", *rest) for n, text, *rest in fake.exercises]
    return fake


@pytest.fixture
def outbox():
    return []


@pytest.fixture
def app(settings, provider, outbox):
    return create_app(settings, provider, lambda *mail: outbox.append(mail))


@pytest.fixture
def client(app):
    return TestClient(app)


@pytest.fixture
def engine(app, settings):
    found = make_engine(settings.resolved_database_url)
    yield found
    found.dispose()


def last_code(outbox, email):
    return next(re.search(r"\b\d{6}\b", text)[0] for to, _, text in reversed(outbox) if to == email)


def ask_code(client, email):
    return client.post("/api/auth/code", json={"email": email})


def come_in(client, engine, outbox, email, device="iPad", agree=True):
    """Invite someone and sign them in; returns their headers."""
    with Session(engine) as db:
        accounts.invite(db, email)
    assert ask_code(client, email).json() == {"ok": True}
    body = {"email": email, "code": last_code(outbox, email), "device": device}
    answer = client.post("/api/auth/session", json=body)
    assert answer.status_code == 200, answer.text
    headers = {"Authorization": f"Bearer {answer.json()['token']}"}
    if agree:
        yes = {"version": accounts.TERMS, "adult": True}
        assert client.post("/api/account/consent", headers=headers, json=yes).status_code == 200
    return headers


def forget_codes(engine):
    """As if an hour had gone by since the last code."""
    with Session(engine) as db:
        for row in db.exec(select(LoginCode)).all():
            db.delete(row)
        db.commit()


def selection(name="image"):
    return {name: ("selection.png", png(), "image/png")}


def settle_in(client, me):
    """Give an account one of everything."""

    def ok(response):
        assert response.status_code == 200, response.text
        return response

    ink = json.dumps([{"id": SECRET, "page_id": "p1", "points": [[1, 2, 0.5]]}])
    data = {"subject": "general", "strokes": ink, "request_id": REQUEST}
    ok(client.post("/api/check", headers=me, data=data, files=selection()))
    for what in ("hint", "level/2", "solve"):
        ok(client.post(f"/api/checks/{REQUEST}/{what}", headers=me))
    said = {"message": f"¿Por qué, {SECRET}?"}
    ok(client.post(f"/api/checks/{REQUEST}/chat", headers=me, data=said, files=selection()))
    saved = {"check_id": REQUEST, "step_id": "s3", "error_type": "arithmetic"}
    entry = ok(client.post("/api/errors", headers=me, json=saved | {"subject_name": SECRET}))
    asked = {"subject_name": SECRET, "request_id": ROUND}
    made = ok(client.post("/api/review/generate", headers=me, json=asked))
    book = exported(title=SECRET)
    book["pages"][0]["page"]["asset_id"] = PICTURE
    ok(client.put(f"/api/notebooks/{NOTEBOOK}", headers=me, json=book))
    ok(client.post(f"/api/assets/{PICTURE}", headers=me, files=selection()))
    ok(client.post(f"/api/checks/{REQUEST}/report", headers=me, json={"note": SECRET}))
    return entry.json()["id"], made.json()["exercises"][0]["id"]


def calls(error_id, exercise_id, device_id):
    """How to reach Ana's things through every route: (method, path) -> request, answer.

    The answer is what whoever does not own them must get: a refusal, or a 200
    that says nothing about them. In an order that also works for Ana herself.
    """
    check = {"check_id": REQUEST}
    book = {"notebook_id": NOTEBOOK}
    data = {"subject": "general"}
    form = {"data": data, "files": selection()}
    return {
        ("GET", "/api/health"): ({}, {}, 200),
        ("GET", "/api/backup/status"): ({}, {}, 200),
        ("GET", "/api/usage"): ({}, {}, 200),
        ("GET", "/api/taxonomy"): ({}, {}, 200),
        ("GET", "/api/errors"): ({}, {}, 200),
        ("GET", "/api/search"): ({}, {"params": {"q": SECRET[:-3]}}, 200),
        ("GET", "/api/notebooks"): ({}, {}, 200),
        ("GET", "/api/account"): ({}, {}, 200),
        ("GET", "/api/credits"): ({}, {}, 200),
        ("POST", "/api/plot"): ({}, form, 200),
        # Someone else's request id: not the review, and not paid for either.
        ("POST", "/api/check"): ({}, form | {"data": data | {"request_id": REQUEST}}, 404),
        ("GET", "/api/checks/{check_id}"): (check, {}, 404),
        # Before the correction, which takes the entry out of the bank.
        ("POST", "/api/errors"): ({}, {"json": {"check_id": REQUEST, "step_id": "s3"}}, 404),
        ("PATCH", "/api/errors/{error_id}"): (
            {"error_id": error_id},
            {"json": {"resolved": False}},
            404,
        ),
        ("DELETE", "/api/errors/{error_id}"): ({"error_id": error_id}, {}, 404),
        ("POST", "/api/checks/{check_id}/steps/{step_id}"): (
            check | {"step_id": "s3"},
            {"data": {"latex": "x = 3"}},
            404,
        ),
        ("POST", "/api/checks/{check_id}/hint"): (check, {}, 404),
        ("POST", "/api/checks/{check_id}/level/2"): (check, {}, 404),
        ("POST", "/api/checks/{check_id}/solve"): (check, {}, 404),
        ("POST", "/api/checks/{check_id}/report"): (check, {"json": {"share": True}}, 404),
        ("GET", "/api/checks/{check_id}/chat"): (check, {}, 404),
        ("POST", "/api/checks/{check_id}/chat"): (check, {"data": {"message": "hola"}}, 404),
        ("POST", "/api/review/generate"): (
            {},
            {"json": {"subject_name": SECRET, "request_id": ROUND}},
            404,
        ),
        ("GET", "/api/notebooks/{notebook_id}"): (book, {}, 404),
        ("GET", "/api/notebooks/{notebook_id}/checks"): (book, {}, 404),
        ("PUT", "/api/notebooks/{notebook_id}"): (book, {"json": exported(title="Otra")}, 404),
        ("DELETE", "/api/notebooks/{notebook_id}"): (book, {}, 404),
        ("GET", "/api/assets/{asset_id}"): ({"asset_id": PICTURE}, {}, 404),
        # Goes to a folder of one's own: allowed, and it does not touch Ana's.
        ("POST", "/api/assets/{asset_id}"): ({"asset_id": PICTURE}, {"files": selection()}, 200),
        ("DELETE", "/api/account/devices/{device_id}"): ({"device_id": device_id}, {}, 404),
        ("POST", "/api/account/consent"): (
            {},
            {"json": {"version": accounts.TERMS, "adult": True}},
            200,
        ),
        ("DELETE", "/api/auth/session"): ({}, {}, 200),
        # Needs a session, and hers was just closed: tried on its own further down.
        ("POST", "/api/account/delete"): ({}, {"json": {"email": ANA}}, 401),
    }


def routes_of(app) -> set[tuple[str, str]]:
    return {(m, r.path) for r in app.routes if isinstance(r, APIRoute) for m in r.methods}


def everything_of(engine, settings, email):
    """Every row and every file of one account."""
    with Session(engine) as db:
        user = accounts.find(db, email).id
        rows = {
            table.__name__: [
                r.model_dump() for r in db.exec(select(table)).all() if r.owner_id == user
            ]
            for table in Owned.__subclasses__()
        }
        devices = db.exec(select(AuthSession.id).where(AuthSession.user_id == user)).all()
    files = {
        str(f.relative_to(settings.data_dir)): hashlib.sha256(f.read_bytes()).hexdigest()
        for f in sorted(settings.data_dir.rglob("*"))
        if f.is_file() and user in f.parts
    }
    return {"rows": rows, "files": files, "devices": devices}


@pytest.fixture
def settled(client, engine, outbox):
    """Ana with one of everything, Beto with nothing, and how to reach Ana's."""
    ana, beto = (come_in(client, engine, outbox, who) for who in (ANA, BETO))
    ids = settle_in(client, ana)
    forget_codes(engine)
    come_in(client, engine, outbox, ANA, device="Laptop")
    devices = client.get("/api/account", headers=ana).json()["devices"]
    device = next(d["id"] for d in devices if not d["current"])
    return ana, beto, calls(*ids, device), ids


def send(client, headers, method, path, request):
    values, extra, _ = request
    return client.request(method, path.format(**values), headers=headers, **extra)


def test_every_route_is_in_the_table_and_wants_a_session(app, client, settled, provider):
    _, _, table, _ = settled
    # A route of the API that is not here has not been checked against a second account.
    assert routes_of(app) == set(table) | OPEN
    paid = provider.calls
    for (method, path), request in table.items():
        for headers in ({}, {"Authorization": "Bearer the-personal-token"}):
            answer = send(client, headers, method, path, request)
            assert answer.status_code == 401, (method, path, answer.status_code)
    assert provider.calls == paid


def test_no_route_reaches_what_belongs_to_another_account(
    client, settled, engine, settings, provider
):
    ana, beto, table, _ = settled
    before = everything_of(engine, settings, ANA)
    # The snapshot is worth something: there is at least one of each.
    assert all(before["rows"].values()) and len(before["files"]) == 4
    paid = provider.calls

    for (method, path), request in table.items():
        answer = send(client, beto, method, path, request)
        assert answer.status_code == request[2], (method, path, answer.text)
        for private in (SECRET, ANA, REQUEST, NOTEBOOK):
            assert private not in answer.text, (method, path)

    assert everything_of(engine, settings, ANA) == before
    # Only the graph was paid: nothing is spent before finding out it is not yours.
    assert provider.calls == paid + 1

    # The same requests do work for Ana: they were refused for whose they are, nothing else.
    for (method, path), request in table.items():
        if path == "/api/account/delete":
            continue
        answer = send(client, ana, method, path, request)
        assert answer.status_code == 200, (method, path, answer.text)


def test_an_attempt_and_an_exam_cannot_use_what_another_account_wrote(client, settled, provider):
    _, beto, _, (_, exercise_id) = settled
    data = {"subject": "general", "exercise_id": exercise_id}
    answer = client.post("/api/check", headers=beto, data=data, files=selection())
    assert answer.status_code == 404

    notes = {"subject_name": "Mía", "check_ids": [REQUEST], "notes": ["x + 1 = 2"]}
    client.post("/api/review/generate", headers=beto, json=notes)
    assert "x + 1 = 2" in provider.instructions[-1] and SECRET not in provider.instructions[-1]


def test_each_one_sees_their_own_spending_and_the_server_adds_up_all(client, settled, engine):
    ana, beto, _, _ = settled
    spent = client.get("/api/usage", headers=ana).json()
    assert spent["credits"] < 100 and spent["checks_this_month"] == 1
    nothing = client.get("/api/usage", headers=beto).json()
    assert nothing["credits"] == 100 and nothing["checks_this_month"] == 0
    # What it costs whoever runs the server is not told to anybody.
    assert spent["month_spend_usd"] == spent["budget_usd"] == nothing["budget_usd"] == 0

    with Session(engine) as db:
        db.add(UsageLog(endpoint="check", model="m", cost_usd=100.0))
        db.commit()
    form = {"data": {"subject": "general"}, "files": selection()}
    refused = client.post("/api/check", headers=beto, **form)
    assert refused.status_code == 402
    # Beto is not told what others spent, nor which setting to change.
    assert "MONTHLY" not in refused.text and "100" not in refused.text


def test_two_accounts_may_keep_the_same_picture(client, settled, engine, settings):
    ana, beto, _, _ = settled
    url = f"/api/assets/{PICTURE}"
    assert client.get(url, headers=beto).status_code == 404
    client.post(url, headers=beto, files=selection())
    client.put(
        f"/api/notebooks/{PICTURE}", headers=beto, json=exported(notebook_id=PICTURE, title="Mío")
    )
    client.delete(f"/api/notebooks/{PICTURE}", headers=beto)
    assert client.get(url, headers=ana).content == png()


# --- the session that only sees its own ---------------------------------------


def test_every_table_with_something_of_a_person_says_whose_it_is():
    apart = {"user", "logincode", "authsession"}
    owned = {table.__tablename__ for table in Owned.__subclasses__()}
    assert set(SQLModel.metadata.tables) == owned | apart


def test_a_query_that_forgets_about_owners_still_sees_only_its_own(engine):
    a, b = "a" * 32, "b" * 32
    for who, cost in ((a, 1.0), (b, 10.0)):
        with OwnedSession(engine, who) as db:
            db.add(UsageLog(endpoint="check", model="m", cost_usd=cost, owner_id="someone-else"))
            db.add(ChatMessage(check_id="same", role="user", content=who))
            db.commit()
    with OwnedSession(engine, a) as db:
        from sqlalchemy import delete, func, update

        assert [m.content for m in db.exec(select(ChatMessage)).all()] == [a]
        assert db.exec(select(func.count()).select_from(ChatMessage)).one() == 1
        assert db.exec(select(func.sum(UsageLog.cost_usd))).one() == 1.0
        joined = select(ChatMessage, UsageLog).join(UsageLog, UsageLog.endpoint == "check")
        assert len(db.exec(joined).all()) == 1
        assert month_spend(db) == 1.0 and month_spend(db, everyone=True) == 11.0
        theirs = db.exec(select(ChatMessage.id), execution_options={"everyone": True}).all()
        assert [db.get(ChatMessage, i) is None for i in theirs] == [False, True]
        db.execute(update(ChatMessage).values(content="changed"))
        db.execute(delete(UsageLog))
        db.commit()
    with OwnedSession(engine, b) as db:
        assert db.exec(select(ChatMessage)).one().content == b
        assert month_spend(db) == 10.0


def test_what_others_wrote_does_not_crowd_a_search(engine):
    from sqlalchemy import text

    from app.search import MAX_HITS, search

    a, b = "a" * 32, "b" * 32
    blank = {"subject": "general", "image_path": "", "steps_json": "{}"}
    rest = blank | {"verification_json": "{}", "model": "m", "prompt_version": "1"}
    for who, count in ((a, MAX_HITS + 5), (b, 1)):
        with OwnedSession(engine, who) as db:
            for n in range(count):
                db.add(Check(id=f"{who[0]}{n}", **rest))
                db.connection().execute(
                    text("INSERT INTO search_index VALUES (:id, 'steps', 'laplace')"),
                    {"id": f"{who[0]}{n}"},
                )
            db.commit()
    with OwnedSession(engine, b) as db:
        assert [hit.check_id for hit in search(db, "laplace")] == ["b0"]


def test_folders_are_made_only_for_real_accounts(tmp_path):
    assert folder_for(tmp_path, OWNER) == tmp_path
    for odd in ("..", "../x", "", "A" * 32, "a" * 31):
        with pytest.raises(ValueError):
            folder_for(tmp_path, odd)


def test_what_was_there_before_accounts_belongs_to_the_owner(tmp_path):
    """The migration, over a database as the previous version left it."""
    from alembic import command
    from alembic.config import Config

    from app.config import MIGRATIONS_DIR
    from app.db import migrate

    url = f"sqlite:///{(tmp_path / 'old.db').as_posix()}"
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS_DIR))
    config.set_main_option("sqlalchemy.url", url)
    command.upgrade(config, "0010")
    old = make_engine(url)
    with old.begin() as db:
        db.exec_driver_sql(
            "INSERT INTO notebookbackup (id, title, updated_at) VALUES ('n', 'Tarea', '2026-12-01')"
        )
        db.exec_driver_sql(
            "INSERT INTO usagelog (endpoint, model, input_tokens, output_tokens, cost_usd, "
            "created_at) VALUES ('check', 'm', 1, 1, 0.5, '2026-12-01')"
        )
    migrate(url)
    migrate(url)  # and starting again changes nothing
    with OwnedSession(old, OWNER) as db:
        assert db.exec(select(NotebookBackup)).one().title == "Tarea"
        assert db.exec(select(UsageLog)).one().cost_usd == 0.5
    with OwnedSession(old, "a" * 32) as db:
        assert db.exec(select(NotebookBackup)).all() == []
    old.dispose()


# --- coming in ----------------------------------------------------------------


def test_a_code_by_email_opens_a_session_and_nothing_is_kept_in_the_clear(
    client, engine, outbox, settings
):
    ana = come_in(client, engine, outbox, ANA, device="  iPad   de Ana ")
    token = ana["Authorization"].removeprefix("Bearer ")
    code = last_code(outbox, ANA)

    mine = client.get("/api/account", headers=ana).json()

    assert mine["email"] == ANA
    assert [(d["name"], d["current"]) for d in mine["devices"]] == [("iPad de Ana", True)]
    stored = (settings.data_dir / "paso.db").read_bytes()
    assert token.encode() not in stored
    with Session(engine) as db:
        row = db.exec(select(LoginCode)).one()
        assert row.used and row.code_hash != code
    # A code opens one door, once.
    again = client.post("/api/auth/session", json={"email": ANA, "code": code})
    assert again.status_code == 401


def test_asking_for_a_code_does_not_tell_who_has_an_account(client, engine, outbox):
    with Session(engine) as db:
        accounts.invite(db, ANA)
    known, unknown = ask_code(client, "  Ana@Example.com "), ask_code(client, "nadie@example.com")
    assert (known.status_code, known.json()) == (unknown.status_code, unknown.json())
    assert [to for to, *_ in outbox] == [ANA]
    wrong = {"code": "000000"}
    answers = [
        client.post("/api/auth/session", json={"email": e} | wrong)
        for e in (ANA, "nadie@example.com")
    ]
    assert answers[0].json() == answers[1].json() and answers[0].status_code == 401
    assert ask_code(client, "no es un correo").status_code == 422


def wrong_code(code):
    return f"{(int(code) + 1) % 10**6:06d}"


def test_a_code_stands_five_guesses_even_all_at_once(client, engine, outbox):
    with Session(engine) as db:
        accounts.invite(db, ANA)
    ask_code(client, ANA)
    code = last_code(outbox, ANA)
    bad = {"email": ANA, "code": wrong_code(code)}

    tries = [
        threading.Thread(target=lambda: client.post("/api/auth/session", json=bad))
        for _ in range(12)
    ]
    for thread in tries:
        thread.start()
    for thread in tries:
        thread.join()

    with Session(engine) as db:
        assert db.exec(select(LoginCode)).one().attempts == accounts.CODE_ATTEMPTS
    # Not even the right one now.
    answer = client.post("/api/auth/session", json={"email": ANA, "code": code})
    assert answer.status_code == 401


def test_codes_run_out_of_time_and_only_the_newest_counts(engine):
    start = datetime.now(UTC)
    with Session(engine) as db:
        accounts.invite(db, ANA)
        first = accounts.issue_code(db, ANA, now=start)
        late = start + timedelta(minutes=accounts.CODE_MINUTES)
        assert accounts.sign_in(db, ANA, first, now=late) is None
        second = accounts.issue_code(db, ANA, now=start + timedelta(minutes=2))
        soon = start + timedelta(minutes=3)
        assert first == second or accounts.sign_in(db, ANA, first, now=soon) is None
        assert accounts.sign_in(db, ANA, f" {second} ", now=soon)


def test_nobody_can_flood_an_inbox(engine):
    start = datetime.now(UTC)
    with Session(engine) as db:
        accounts.invite(db, ANA)
        sent = [
            accounts.issue_code(db, ANA, now=start + timedelta(minutes=m)) is not None
            for m in range(24 * 60 - 1)
        ]
        assert sum(sent[:60]) == accounts.CODES_PER_HOUR
        assert sum(sent) == accounts.CODES_PER_DAY
        assert accounts.issue_code(db, ANA, now=start + timedelta(days=2)) is not None


def test_a_lost_device_can_be_signed_out_from_another(client, engine, outbox):
    lost = come_in(client, engine, outbox, ANA, device="iPad perdido")
    forget_codes(engine)
    here = come_in(client, engine, outbox, ANA, device="Laptop")
    devices = client.get("/api/account", headers=here).json()["devices"]
    gone = next(d["id"] for d in devices if d["name"] == "iPad perdido")

    assert client.delete(f"/api/account/devices/{gone}", headers=here).status_code == 200

    refused = client.get("/api/notebooks", headers=lost)
    assert refused.status_code == 401 and "Vuelve a entrar" in refused.json()["detail"]
    assert client.get("/api/notebooks", headers=here).status_code == 200
    assert client.delete("/api/auth/session", headers=here).status_code == 200
    assert client.get("/api/notebooks", headers=here).status_code == 401


def test_blocking_an_account_takes_effect_at_once_and_deletes_nothing(client, settled, engine):
    ana, _, _, _ = settled
    for blocked, status in ((True, 401), (False, 200)):
        with Session(engine) as db:
            user = accounts.find(db, ANA)
            user.blocked = blocked
            db.add(user)
            db.commit()
        assert client.get(f"/api/checks/{REQUEST}", headers=ana).status_code == status


def test_a_session_nobody_uses_ends(client, engine, outbox):
    ana = come_in(client, engine, outbox, ANA)

    def seen(days):
        with Session(engine) as db:
            row = db.exec(select(AuthSession)).one()
            before, row.last_seen_at = row.last_seen_at, datetime.now(UTC) - timedelta(days=days)
            db.add(row)
            db.commit()
            return before

    seen(accounts.SESSION_DAYS - 1)
    assert client.get("/api/health", headers=ana).status_code == 200
    # Using it counts from today again.
    assert datetime.now(UTC) - seen(accounts.SESSION_DAYS + 1).replace(tzinfo=UTC) < timedelta(
        minutes=1
    )
    assert client.get("/api/health", headers=ana).status_code == 401


def test_a_mail_that_cannot_be_sent_is_noted_without_the_address(
    settings, provider, engine, caplog
):
    def broken(*_):
        raise OSError("connection refused")

    client = TestClient(create_app(settings, provider, broken))
    with Session(engine) as db:
        accounts.invite(db, ANA)
    assert ask_code(client, ANA).json() == {"ok": True}
    assert "No se pudo enviar" in caplog.text and ANA not in caplog.text

    without = TestClient(create_app(settings, provider))
    assert ask_code(without, ANA).status_code == 503


@pytest.mark.parametrize("port", [587, 465])
def test_the_mail_password_never_travels_in_the_clear(settings, monkeypatch, port):
    from app import mail

    done = []

    class Server:
        def __init__(self, **where):
            done.append(("open", where["port"], "context" in where))

        def __enter__(self):
            return self

        def __exit__(self, *_):
            done.append("close")

        def starttls(self, context):
            assert context.check_hostname
            done.append("starttls")

        def login(self, *who):
            done.append(who)

        def send_message(self, message):
            done.append((message["To"], message["Subject"]))

    monkeypatch.setattr(mail.smtplib, "SMTP", Server)
    monkeypatch.setattr(mail.smtplib, "SMTP_SSL", Server)
    assert mail.smtp_mailer(settings) is None  # nothing configured
    setup = {"smtp_host": "mail.example.com", "smtp_port": port, "smtp_user": "u"}
    send = mail.smtp_mailer(
        settings.model_copy(update=setup | {"smtp_password": "p", "mail_from": "w@example.com"})
    )
    send(ANA, "Hola", "ñandú")
    safe = ["starttls"] if port == 587 else []
    assert done == [("open", port, port == 465), *safe, ("u", "p"), (ANA, "Hola"), "close"]


def test_a_personal_server_has_no_accounts(settings, provider):
    personal = settings.model_copy(update={"accounts_enabled": False})
    client = TestClient(create_app(personal, provider))
    assert ask_code(client, ANA).status_code == 404
    me = {"Authorization": "Bearer the-personal-token"}
    assert client.get("/api/account", headers=me).status_code == 404
    assert client.get("/api/health", headers=me).status_code == 200


def test_readings_are_not_shared_between_accounts(client, settled, provider):
    """The same picture is read again: the cache would hand over what somebody else's says."""
    _, beto, _, _ = settled
    provider.page = None
    data = {"subject": "general"}
    answer = client.post("/api/check", headers=beto, data=data, files=selection())
    assert answer.status_code == 200 and SECRET not in answer.text


# --- the command --------------------------------------------------------------


def test_the_command_invites_lists_and_helps_someone_in(
    client, engine, settings, monkeypatch, capsys
):
    monkeypatch.setattr("app.accounts.get_settings", lambda: settings)

    def run(*args):
        code = accounts.main(list(args))
        return code, capsys.readouterr()

    assert run("invite", "Ana@Example.com", BETO)[0] == 0
    assert "ya tenía cuenta" in run("invite", ANA)[1].out
    assert run("invite", "nada")[0] == 1
    code = re.search(r"\d{6}", run("code", ANA)[1].out)[0]
    assert client.post("/api/auth/session", json={"email": ANA, "code": code}).status_code == 200
    assert "1 dispositivo" in run("list")[1].out
    assert "Cerré 1" in run("signout", ANA)[1].out
    run("block", ANA)
    assert "bloqueada" in run("list")[1].out and run("code", ANA)[0] == 1
    run("unblock", ANA)
    assert run("code", ANA)[0] == 0 and run("code", "nadie@example.com")[0] == 1
    with Session(engine) as db:
        assert len(db.exec(select(User)).all()) == 2


def test_the_command_does_not_make_a_database(settings, tmp_path, monkeypatch, capsys):
    empty = settings.model_copy(update={"data_dir": tmp_path / "nothing"})
    monkeypatch.setattr("app.accounts.get_settings", lambda: empty)
    assert accounts.main(["list"]) == 1 and "arranca el servidor" in capsys.readouterr().err
    assert not (tmp_path / "nothing").exists()


def test_the_pictures_of_every_account_are_backed_up_and_come_back(client, settled, settings):
    from app.backup import create, restore

    ana, _, _, _ = settled
    archive = create(settings)
    fresh = settings.model_copy(
        update={"data_dir": settings.data_dir.parent / "new", "backup_dir": archive.parent}
    )
    restore(fresh, archive)
    back = TestClient(create_app(fresh, FakeProvider()))
    assert back.get(f"/api/assets/{PICTURE}", headers=ana).content == png()
    assert SECRET in back.get(f"/api/notebooks/{NOTEBOOK}", headers=ana).text
    assert back.get(f"/api/checks/{REQUEST}", headers=ana).status_code == 200


def test_the_ids_of_the_test_are_ids_the_app_would_make():
    # Otherwise the 404s above could be about their shape and prove nothing.
    from app.api.notebooks import NOTEBOOK_ID

    assert NOTEBOOK_ID.fullmatch(PICTURE) and re.fullmatch(r"[0-9a-f]{32}", REQUEST)
    assert Check.__tablename__ == "check"


def test_deleting_an_account_leaves_nothing_of_it(app, client, settled, engine, settings):
    ana, beto, _, _ = settled
    settle = client.put(
        f"/api/notebooks/{PICTURE}", headers=beto, json=exported(notebook_id=PICTURE, title="Mío")
    )
    assert settle.status_code == 200
    his = everything_of(engine, settings, BETO)
    with Session(engine) as db:
        gone = accounts.find(db, ANA).id
        cost = month_spend(db, everyone=True)

    wrong = client.post("/api/account/delete", headers=ana, json={"email": BETO})
    assert wrong.status_code == 422 and client.get("/api/account", headers=ana).status_code == 200

    typed = {"email": f" {ANA.upper()} "}
    assert client.post("/api/account/delete", headers=ana, json=typed).status_code == 200
    assert client.get("/api/account", headers=ana).status_code == 401
    # Byte by byte, in the database and out of it: neither the words nor the id.
    for file in settings.data_dir.rglob("*"):
        assert gone not in str(file)
        if file.is_file() and not file.name.endswith(("-wal", "-shm")):
            data = file.read_bytes().lower()  # the search index keeps words in lower case
            for private in (SECRET, ANA, gone, REQUEST):
                assert private.lower().encode() not in data, (file, private)
    assert everything_of(engine, settings, BETO) == his
    # The month's limit still counts what it cost.
    with Session(engine) as db:
        assert month_spend(db, everyone=True) == pytest.approx(cost)


def test_a_table_with_the_deleted_owners_cost_cannot_be_an_account():
    from app.ownership import GONE, USER_ID

    assert not USER_ID.fullmatch(GONE)


def test_whoever_signs_out_can_come_back_at_once(client, engine, outbox):
    ana = come_in(client, engine, outbox, ANA)
    client.delete("/api/auth/session", headers=ana)
    ask_code(client, ANA)
    assert len(outbox) == 2
    # But a code nobody has used yet is not sent again on every tap.
    ask_code(client, ANA)
    assert len(outbox) == 2
