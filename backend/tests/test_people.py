"""What has to hold before inviting anyone (phase 6d): they agree first, a deleted
account does not come back, and nobody can stall or fill the server for the rest."""

from __future__ import annotations

import io
import json
import re
import shutil
import threading
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session

from app import accounts, backup
from app.api.limits import SMALL_BYTES
from app.api.main import create_app
from app.db import make_engine
from app.ownership import bytes_of
from app.verification.pool import VerifierPool
from tests.test_accounts import (
    ANA,
    BETO,
    PICTURE,
    app,
    client,
    come_in,
    engine,
    outbox,
    provider,
    selection,
    settings,
    settled,
)
from tests.test_api import NOTEBOOK, exported, png

LEGAL = Path(__file__).parents[2] / "frontend" / "src" / "account" / "legal"
CHECK = {"data": {"subject": "general"}, "files": selection()}


def credits_of(client, me):
    return client.get("/api/credits", headers=me).json()["total"]


# --- agreeing -----------------------------------------------------------------


def test_nothing_reaches_the_model_before_they_agree(client, engine, outbox, provider):
    ana = come_in(client, engine, outbox, ANA)
    made = client.post("/api/check", headers=ana, **CHECK).json()["id"]
    beto = come_in(client, engine, outbox, BETO, agree=False)
    assert client.get("/api/account", headers=beto).json()["agreed"] is False
    before = credits_of(client, beto)
    paid = provider.calls
    for path in ("/api/check", "/api/plot"):
        refused = client.post(path, headers=beto, **CHECK)
        assert refused.status_code == 428 and refused.json()["detail"] == accounts.CONSENT_FIRST
    assert provider.calls == paid and credits_of(client, beto) == before
    # Writing and keeping notes needs no agreement about the AI.
    url = f"/api/notebooks/{NOTEBOOK}?base=0"
    assert client.put(url, headers=beto, json=exported()).status_code == 200

    # The terms changed: the helps of an older review stop too, chat included.
    with Session(engine) as db:
        user = accounts.find(db, ANA)
        user.agreed_to = "2020-01-01"
        db.add(user)
        db.commit()
    paid = provider.calls
    helps = {"hint": {}, "level/2": {}, "solve": {}, "steps/s3": {"data": {"latex": "x=3"}}}
    helps["chat"] = {"data": {"message": "hola"}}
    for what, extra in helps.items():
        answer = client.post(f"/api/checks/{made}/{what}", headers=ana, **extra)
        assert answer.status_code == 428, (what, answer.text)
    assert provider.calls == paid


def test_agreeing_needs_the_current_texts_and_being_of_age(client, engine, outbox):
    beto = come_in(client, engine, outbox, BETO, agree=False)

    def say(**body):
        return client.post("/api/account/consent", headers=beto, json=body).status_code

    assert say(version=accounts.TERMS, adult=False) == 422
    assert say(version="2020-01-01", adult=True) == 409
    assert client.post("/api/check", headers=beto, **CHECK).status_code == 428
    assert say(version=accounts.TERMS, adult=True) == 200
    assert client.get("/api/account", headers=beto).json()["agreed"] is True
    assert client.post("/api/check", headers=beto, **CHECK).status_code == 200


def test_the_texts_say_what_the_server_does(settings):
    texts = {f.stem: f.read_text(encoding="utf-8") for f in LEGAL.glob("*.md")}
    assert set(texts) == {"privacidad", "terminos"}
    for text in texts.values():
        assert f"Versión: {accounts.TERMS}" in text
    notice = texts["privacidad"]
    assert f"{accounts.PROMISED_DAYS} días" in notice and "Anthropic" in notice
    assert f"{accounts.SESSION_DAYS} días" in notice
    assert f"{accounts.CODE_MINUTES} minutos" in notice


# --- what one person can do to the rest ----------------------------------------


def test_a_large_body_is_refused_before_reading_it(client, settled):
    ana, *_ = settled
    url = f"/api/notebooks/{NOTEBOOK}"
    big = b"x" * (SMALL_BYTES + 1)
    origin = {"Origin": "https://paso-libreta.paso-frontend.workers.dev"}
    refused = client.put(url, content=big, headers=origin)
    # The app can read the reason: the browser hides an answer without this.
    assert refused.status_code == 401 and "access-control-allow-origin" in refused.headers
    assert client.post("/api/auth/code", content=big).status_code == 401
    huge = {"Content-Length": str(70 * 1024 * 1024)}
    assert client.put(url, content=b"x", headers=ana | huge).status_code == 413
    # Without saying how long it is, it could be anything.
    assert client.put(url, content=iter([b"{}"])).status_code == 401


def test_a_body_that_never_ends_is_cut_off():
    import asyncio

    from app.api.limits import BodyLimit

    got = []

    async def greedy(_scope, receive, _send):
        while (message := await receive())["type"] == "http.request":
            got.append(len(message["body"]))

    async def endless():
        return {"type": "http.request", "body": b"x" * 100, "more_body": True}

    scope = {"type": "http", "method": "PUT", "headers": [(b"authorization", b"Bearer good")]}
    limit = BodyLimit(greedy, allowed=lambda token: token == "good", most=1000)
    with pytest.raises(ValueError):
        asyncio.run(limit(scope, endless, None))
    assert sum(got) == 1000


def test_each_account_has_only_so_much_room(client, settled, settings, provider):
    ana, beto, *_ = settled
    who = client.get("/api/account", headers=beto).json()["id"]
    url = f"/api/notebooks/{PICTURE}"
    book = exported(notebook_id=PICTURE, strokes=4000)
    settings.storage_mb = 1
    client = TestClient(create_app(settings, provider, lambda *_: None))
    # Saving the same notebook over and over does not fill it: two versions are kept.
    for revision in range(4):
        answer = client.put(f"{url}?base={revision}", headers=beto, json=book)
        assert answer.status_code == 200, answer.text
    noise = Image.effect_noise((1600, 1600), 90)
    raw = io.BytesIO()
    noise.save(raw, format="PNG")
    asset = {"files": {"image": ("p.png", raw.getvalue(), "image/png")}}

    full = client.post(f"/api/assets/{NOTEBOOK}", headers=beto, **asset)
    assert full.status_code == 413 and "espacio" in full.json()["detail"]
    assert bytes_of(settings.data_dir, who) < 1024 * 1024
    # Ana has her own.
    assert client.put(f"/api/notebooks/{NOTEBOOK}", headers=ana, json=exported()).status_code == 200


def test_a_small_file_with_an_enormous_picture_is_refused(client, settled, provider):
    _, beto, *_ = settled
    raw = io.BytesIO()
    Image.new("1", (20_000, 20_000)).save(raw, format="PNG")
    assert len(raw.getvalue()) < 200_000
    before, paid = credits_of(client, beto), provider.calls
    files = {"image": ("bomb.png", raw.getvalue(), "image/png")}
    for path in ("/api/check", "/api/plot"):
        answer = client.post(path, headers=beto, data={"subject": "general"}, files=files)
        assert answer.status_code == 400, answer.text
    assert client.post(f"/api/assets/{NOTEBOOK}", headers=beto, files=files).status_code == 422
    assert provider.calls == paid and credits_of(client, beto) == before


def test_one_hard_exercise_does_not_make_the_others_wait():
    pool = VerifierPool(2, timeout_seconds=5)
    stuck, release, order = threading.Event(), threading.Event(), []

    def hard():
        with pool.borrow() as worker:
            order.append(("hard", id(worker)))
            stuck.set()
            release.wait(5)

    thread = threading.Thread(target=hard)
    thread.start()
    assert stuck.wait(5)
    started = time.perf_counter()
    for _ in range(3):
        with pool.borrow() as worker:
            order.append(("easy", id(worker)))
    assert time.perf_counter() - started < 1
    release.set()
    thread.join()
    assert len({who for kind, who in order if kind == "easy"} | {order[0][1]}) == 2
    # Warming reaches each one of them exactly once.
    seen, both = [], threading.Barrier(2)

    def warm(worker):
        both.wait(5)
        seen.append(id(worker))

    pool.warm(warm)
    for _ in range(100):
        if len(seen) == 2 and pool._free.qsize() == 2:
            break
        time.sleep(0.02)
    assert len(set(seen)) == 2 and pool._free.qsize() == 2


# --- deleting, for good ---------------------------------------------------------


@pytest.fixture
def offsite(tmp_path, monkeypatch):
    """The external storage: a folder, with the few things rclone is asked for."""
    base = tmp_path / "offsite"
    base.mkdir()

    def path_of(name: str) -> Path:
        return (
            base / name.removeprefix("r2:write").strip("/")
            if name.startswith("r2:")
            else Path(name)
        )

    def rclone(what, *args):
        args = [a for a in args if a != "--size-only"]
        source = path_of(args[0])
        if what == "lsf":
            return "".join(f"{p.name}{'/' * p.is_dir()}\n" for p in source.iterdir())
        if what == "copy":
            target = path_of(args[1])
            target.mkdir(parents=True, exist_ok=True)
            if source.is_dir():
                shutil.copytree(source, target, dirs_exist_ok=True)
            else:
                shutil.copy(source, target / source.name)
            return ""
        assert what in ("delete", "deletefile")
        if not source.exists():
            raise backup.BackupError("rclone falló: directory not found")
        for f in [source] if source.is_file() else [f for f in source.rglob("*") if f.is_file()]:
            f.unlink()
        return ""

    monkeypatch.setattr(backup, "_rclone", rclone)
    return base


@pytest.fixture
def settings_with_backup(settings):
    settings.backup_enabled = True
    settings.backup_remote = "r2:write"
    settings.backup_keep_days, settings.backup_keep_weeks, settings.backup_keep_months = 30, 0, 0
    return settings


def test_a_deleted_account_is_gone_from_the_backups_after_what_the_notice_says(
    settings_with_backup,
    client,
    settled,
    offsite,
    capsys,
    monkeypatch,
):
    conf, (ana, beto, *_) = settings_with_backup, settled
    client.post(f"/api/assets/{PICTURE}", headers=beto, files=selection())
    gone, stays = (client.get("/api/account", headers=who).json()["id"] for who in (ana, beto))
    now = datetime.now(UTC)
    first = backup.run_once(conf, now)
    assert first["ok"], first
    places = [offsite, conf.resolved_backup_dir]

    def traces(who: str) -> list[str]:
        found = [str(f) for base in places for f in (base / "assets" / who).rglob("*.png")]
        return found + [str(f) for f in conf.data_dir.rglob("*") if who in f.parts and f.is_file()]

    assert len(traces(gone)) > 2 and len(traces(stays)) > 2
    assert client.post("/api/account/delete", headers=ana, json={"email": ANA}).status_code == 200

    # The next day the backups still hold it, and know they have to let it go.
    assert backup.run_once(conf, now + timedelta(days=1))["ok"]
    assert len(traces(gone)) == 2
    note = (offsite / "erased.jsonl").read_text()
    assert gone in note and ANA not in note

    # Whoever restores that first archive on a new server does not bring Ana back.
    shutil.rmtree(conf.data_dir)
    shutil.rmtree(conf.resolved_backup_dir)
    backup.restore(conf, backup.fetch(conf, first["archive"]))
    raw = make_engine(conf.resolved_database_url)
    with Session(raw) as db:
        assert accounts.find(db, ANA) is not None  # it was in there
    again = TestClient(create_app(conf, provider=object(), mailer=lambda *_: None))
    with Session(raw) as db:
        assert accounts.find(db, ANA) is None and accounts.find(db, BETO) is not None
    raw.dispose()
    assert again.get(f"/api/assets/{PICTURE}", headers=beto).content == png()
    assert not [t for t in traces(gone) if str(conf.data_dir) in t]

    # And when no archive with her can be left, neither are her pictures.
    later = now + timedelta(days=32)
    assert backup.run_once(conf, later)["ok"]
    assert traces(gone) == [] and len(traces(stays)) > 2
    expired = later - timedelta(days=30)
    assert not [f for f in offsite.glob("paso-*") if backup.stamp_of(f.name) < expired]
    # The next copy no longer names her at all.
    assert backup.run_once(conf, later + timedelta(days=1))["ok"]
    assert gone not in (offsite / "erased.jsonl").read_text()


def test_pictures_of_a_deleted_notebook_leave_the_backups_too(settings_with_backup, offsite):
    conf, now = settings_with_backup, datetime.now(UTC)
    owner = "c" * 32
    live = conf.data_dir / "assets" / owner
    live.mkdir(parents=True)
    for one in ("gone.png", "kept.png", "back.png"):
        (live / one).write_bytes(b"1")
    assert backup.run_once(conf, now)["ok"]
    for one in ("gone.png", "back.png"):
        (live / one).unlink()
    backup.note_erased(conf, owner, ["gone.png", "back.png", "../../../etc/passwd"], now)
    (live / "back.png").write_bytes(b"1")  # recovered, and sent up again
    assert backup.run_once(conf, now + timedelta(days=29))["ok"]
    assert (offsite / "assets" / owner / "gone.png").exists()
    assert backup.run_once(conf, now + timedelta(days=31))["ok"]
    for base in (offsite, conf.resolved_backup_dir):
        assert sorted(f.name for f in (base / "assets" / owner).iterdir()) == [
            "back.png",
            "kept.png",
        ]


def test_while_the_remote_is_away_the_note_is_not_lost(settings_with_backup, offsite, monkeypatch):
    conf, now = settings_with_backup, datetime.now(UTC)
    conf.data_dir.mkdir(parents=True, exist_ok=True)
    backup.note_erased(conf, "d" * 32, now=now - timedelta(days=40))

    def away(*_):
        raise backup.BackupError("rclone falló: sin red")

    working = backup._rclone
    monkeypatch.setattr(backup, "_rclone", away)
    assert backup.run_once(conf, now)["ok"] is False
    assert backup.accounts_erased(conf) == ["d" * 32]
    monkeypatch.setattr(backup, "_rclone", working)
    assert backup.run_once(conf, now + timedelta(hours=1))["ok"]
    assert backup.accounts_erased(conf) == []


def test_two_accounts_come_back_whole_and_apart(
    settings_with_backup,
    client,
    settled,
    offsite,
    engine,
    provider,
):
    """The rehearsal of losing the server, with two people in it."""
    conf, (ana, beto, *_) = settings_with_backup, settled
    client.put(f"/api/notebooks/{PICTURE}?base=0", headers=beto, json=exported(PICTURE, 1, "Mío"))

    def seen(who, api):
        routes = ("credits", "notebooks", "errors", "usage", "account")
        got = {r: api.get(f"/api/{r}", headers=who).json() for r in routes}
        got["search"] = api.get("/api/search", headers=who, params={"q": "SECRETO"}).json()
        return got

    before = [seen(who, client) for who in (ana, beto)]
    assert before[0]["notebooks"] != before[1]["notebooks"] and before[0]["search"]["hits"]
    status = backup.run_once(conf)
    assert status["ok"], status
    engine.dispose()
    shutil.rmtree(conf.data_dir)
    shutil.rmtree(conf.resolved_backup_dir)

    backup.restore(conf, backup.fetch(conf))
    fresh = TestClient(create_app(conf, provider, lambda *_: None))
    assert [seen(who, fresh) for who in (ana, beto)] == before
    assert fresh.get(f"/api/assets/{PICTURE}", headers=ana).content == png()
    assert fresh.get(f"/api/assets/{PICTURE}", headers=beto).status_code == 404


def test_the_server_says_whether_it_is_ready_for_people(settings, client, capsys, monkeypatch):
    monkeypatch.setattr(accounts, "get_settings", lambda: settings)
    assert accounts.main(["ready"]) == 1
    said = capsys.readouterr().out
    for missing in ("SMTP_HOST", "BACKUP_REMOTE", "BACKUP_KEEP", "localhost"):
        assert missing in said
    for name, value in {
        "smtp_host": "smtp.example.com",
        "mail_from": "Write <hola@example.com>",
        "backup_enabled": True,
        "backup_remote": "r2:x",
        "backup_keep_weeks": 0,
        "backup_keep_months": 0,
        "allowed_origins": "https://app.example.com,capacitor://localhost",
    }.items():
        setattr(settings, name, value)
    settings.resolved_backup_dir.mkdir(exist_ok=True)
    (settings.resolved_backup_dir / "status.json").write_text(
        json.dumps({"ok": True, "remote": True})
    )
    code = accounts.main(["ready"])
    said = capsys.readouterr().out
    assert code == 0 and "Listo para invitar" in said, said
    assert "test" not in re.sub(r"cuentas mail.*", "", said)  # no key is printed


def test_one_machine_cannot_try_codes_on_everybody(settings, provider, outbox):
    from app.api.accounts import CODES_PER_ADDRESS, ENTRIES_PER_ADDRESS
    from app.api.limits import Crowd

    settings.client_ip_header = "Fly-Client-IP"
    client = TestClient(create_app(settings, provider, lambda *mail: outbox.append(mail)))

    def ask(n, address):
        body = {"email": f"nadie{n}@example.com"}
        headers = {"Fly-Client-IP": address}
        return client.post("/api/auth/code", json=body, headers=headers).status_code

    assert {ask(n, "1.1.1.1") for n in range(CODES_PER_ADDRESS)} == {200}
    assert ask(0, "1.1.1.1") == 429 and ask(0, "2.2.2.2") == 200
    guess = {"email": "nadie@example.com", "code": "000000"}
    codes = [
        client.post("/api/auth/session", json=guess).status_code
        for _ in range(ENTRIES_PER_ADDRESS + 1)
    ]
    assert set(codes[:-1]) == {401} and codes[-1] == 429

    now = [0.0]
    crowd = Crowd(2, clock=lambda: now[0])
    assert [crowd.lets("a"), crowd.lets("a"), crowd.lets("a")] == [True, True, False]
    now[0] = Crowd.WINDOW
    assert crowd.lets("a")


def test_answers_are_not_guessed_at_nor_kept_by_the_browser(client, settled):
    ana, *_ = settled
    for url in ("/api/ping", "/api/credits", f"/api/notebooks/{NOTEBOOK}"):
        headers = client.get(url, headers=ana).headers
        assert headers["x-content-type-options"] == "nosniff"
        assert headers["cache-control"] == "no-store"
    picture = client.get(f"/api/assets/{PICTURE}", headers=ana).headers
    assert picture["x-content-type-options"] == "nosniff" and "cache-control" in picture


def test_second_readings_have_a_limit_per_person(settings, engine, provider, outbox):
    """Past it the mistake is still shown, with a note, and nobody else is affected."""
    second = type(provider)()
    second.model = "strong-model"
    few = settings.model_copy(update={"monthly_confirmations": 1, "monthly_budget_usd": 50.0})
    client = TestClient(
        create_app(few, provider, lambda *mail: outbox.append(mail), confirmer=second)
    )
    ana, beto = come_in(client, engine, outbox, ANA), come_in(client, engine, outbox, BETO)

    def warned(me):
        files = {"image": ("selection.png", png(), "image/png")}
        body = client.post("/api/check", headers=me, data={"subject": "general"}, files=files)
        assert body.status_code == 200, body.text
        return len(body.json()["recognition"]["warnings"])

    assert [warned(ana), warned(ana), warned(beto)] == [0, 1, 0]
    assert second.calls == 2
