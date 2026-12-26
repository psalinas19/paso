# ruff: noqa: F811  (pytest fixtures brought from another file)
"""Credits (phase 6): nobody spends what they do not have, and nothing that failed is charged."""

from __future__ import annotations

import threading
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app import accounts, credits
from app.api.main import create_app
from app.db import Check, CreditEntry, User, make_engine
from app.llm.base import ProviderError
from app.ownership import OwnedSession
from tests.test_accounts import (  # noqa: F401  (the fixtures)
    ANA,
    BETO,
    app,
    client,
    come_in,
    engine,
    outbox,
    selection,
)
from tests.test_accounts import settings as accounts_settings  # noqa: F401
from tests.test_api import AUTH, FakeProvider, events_of
from tests.test_api import settings as personal_settings  # noqa: F401

A = "a" * 32
#: Noon in Mexico, in the middle of a month.
NOON = datetime(2026, 12, 15, 18, tzinfo=UTC)


@pytest.fixture
def provider():
    return FakeProvider()


@pytest.fixture
def settings(accounts_settings):
    return accounts_settings.model_copy(update={"monthly_credits": 20, "daily_credits": 1000})


@pytest.fixture
def purse(app, settings, engine):
    with Session(engine) as db:
        db.add(User(id=A, email=ANA))
        db.commit()
    return credits.Purse(engine, settings)


@pytest.fixture
def ana(client, engine, outbox):
    return come_in(client, engine, outbox, ANA)


def left(purse, now=NOON):
    with OwnedSession(purse.engine, A) as db:
        found = credits.balance(db, purse.settings, now)
        return found.month, found.kept


def give(purse, amount, now=NOON):
    with OwnedSession(purse.engine, A) as db:
        credits.give(db, amount, now=now)


def spend(purse, action="check", now=NOON):
    key = purse.hold(A, action, now=now)
    with OwnedSession(purse.engine, A) as db:
        purse.spend(db, key)
        db.commit()


def kinds(engine):
    with Session(engine) as db:
        rows = db.exec(select(CreditEntry).order_by(CreditEntry.id)).all()
        return [(r.kind, r.amount) for r in rows if r.kind != "monthly"]


def of(client, me):
    return client.get("/api/credits", headers=me).json()


def review(client, me, **data):
    form = {"subject": "general", **data}
    return client.post("/api/check", headers=me, data=form, files=selection())


# --- the ledger ---------------------------------------------------------------


def test_the_months_credits_go_first_and_the_bought_ones_never_expire(purse):
    give(purse, 10)
    assert left(purse) == (20, 10)
    for _ in range(4):
        spend(purse)
    assert left(purse) == (0, 10)
    january = NOON + timedelta(days=31)
    assert left(purse, january) == (20, 10)
    for _ in range(5):
        spend(purse, now=january)
    assert left(purse, january) == (0, 5)
    assert left(purse, january + timedelta(days=900)) == (20, 5)


def test_a_call_can_take_from_both(purse):
    for _ in range(3):
        spend(purse)
    spend(purse, "hint")
    give(purse, 4)
    assert left(purse) == (3, 4)
    key = purse.hold(A, "check", now=NOON)
    assert left(purse) == (0, 2)
    purse.give_back(A, key, failed=True)
    assert left(purse) == (3, 4)  # each one back where it was


def test_the_month_and_the_day_end_at_midnight_in_mexico():
    late = datetime(2027, 1, 1, 5, 59, tzinfo=UTC)  # still December 31 there
    assert credits.month_of(late) == "2026-12"
    assert credits.month_of(late + timedelta(minutes=1)) == "2027-01"
    assert credits.next_month(late).date().isoformat() == "2027-01-01"
    assert credits.day_start(late) == datetime(2026, 12, 31, 6, tzinfo=UTC)


def test_two_requests_at_once_cannot_spend_the_same_credits(purse):
    for _ in range(3):
        spend(purse)  # 5 left: enough for one
    held, refused = [], []

    def ask():
        try:
            held.append(purse.hold(A, "check", now=NOON))
        except credits.NotEnough:
            refused.append(1)

    tries = [threading.Thread(target=ask) for _ in range(8)]
    for thread in tries:
        thread.start()
    for thread in tries:
        thread.join()
    assert len(held) == 1 and len(refused) == 7 and left(purse) == (0, 0)


def test_a_movement_is_closed_once(purse):
    key = purse.hold(A, "check", now=NOON)
    with OwnedSession(purse.engine, A) as db:
        purse.spend(db, key)
        db.commit()
    purse.give_back(A, key, failed=True)  # late: it was already spent
    assert left(purse) == (15, 0)


def test_nobody_can_close_the_movement_of_another(purse):
    key = purse.hold(A, "check", now=NOON)
    purse.give_back("b" * 32, key, failed=True)
    assert left(purse) == (15, 0)


def test_what_a_dead_call_held_comes_back(purse, engine, settings):
    purse.hold(A, "check", now=NOON)
    assert left(purse) == (15, 0)
    # In the next request, if the server is still up...
    purse.hold(A, "hint", now=NOON + credits.HOLD_LIFE + timedelta(minutes=1))
    assert left(purse) == (18, 0)
    # ...and at once when it starts again.
    credits.Purse(engine, settings)
    assert left(purse) == (20, 0)


def test_there_is_a_limit_per_day(purse, settings, engine):
    tight = credits.Purse(engine, settings.model_copy(update={"daily_credits": 12}))
    spend(tight)
    spend(tight)
    with pytest.raises(credits.NotEnough, match="máximo de 12"):
        tight.hold(A, "check", now=NOON)
    spend(tight, "hint")
    spend(tight, now=NOON + timedelta(days=1))


def test_failing_all_day_has_an_end_though_it_is_free(purse):
    for _ in range(credits.FAILURES_PER_DAY):
        purse.give_back(A, purse.hold(A, "check", now=NOON), failed=True)
    assert left(purse) == (20, 0)
    with pytest.raises(credits.NotEnough, match="No se te cobraron"):
        purse.hold(A, "check", now=NOON)
    # A request that was wrong from the start did not cost anybody anything.
    tomorrow = NOON + timedelta(days=1)
    for _ in range(credits.FAILURES_PER_DAY + 1):
        purse.give_back(A, purse.hold(A, "check", now=tomorrow), failed=False)


def test_changing_the_plan_counts_from_this_month_and_never_eats_the_bought_ones(
    purse,
    settings,
    engine,
):
    give(purse, 7)
    for _ in range(3):
        spend(purse)
    for amount, month in ((50, 35), (0, 0), (None, 5)):
        with OwnedSession(engine, A) as db:
            credits.set_allowance(db, settings, amount, now=NOON)
        assert left(purse) == (month, 7)


def test_prices_can_be_replaced_but_not_misspelt(settings):
    assert credits.prices(settings.model_copy(update={"credit_prices": {"check": 9}}))["check"] == 9
    for wrong in ({"chek": 9}, {"check": -1}):
        with pytest.raises(ValueError, match="CREDIT_PRICES"):
            credits.prices(settings.model_copy(update={"credit_prices": wrong}))


def test_a_free_action_is_still_written_down(engine, settings, purse):
    free = credits.Purse(engine, settings.model_copy(update={"credit_prices": {"chat": 0}}))
    spend(free, "chat")
    assert left(free) == (20, 0) and kinds(engine) == [("spent", 0)]


# --- through the API ----------------------------------------------------------


def test_every_paid_action_is_charged_its_price_once(client, ana, provider, engine):
    with Session(engine) as db:
        user = accounts.find(db, ANA).id
    with OwnedSession(engine, user) as db:
        credits.give(db, 100, note="Bienvenida")
    price = credits.PRICES
    assert of(client, ana)["total"] == 120

    made = review(client, ana).json()
    assert made["usage"]["credits"] == 120 - price["check"]
    url = f"/api/checks/{made['id']}"
    spent = price["check"]
    for route, action in (("hint", "hint"), ("level/2", "explain"), ("solve", "solve")):
        for _ in range(2):  # the second time it is already there
            answer = client.post(f"{url}/{route}", headers=ana)
            assert answer.status_code == 200, answer.text
        spent += price[action]
        assert answer.json()["usage"]["credits"] == 120 - spent
    said = client.post(f"{url}/chat", headers=ana, data={"message": "¿Por qué?"})
    spent += price["chat"]
    assert events_of(said)[-1][1]["usage"]["credits"] == 120 - spent
    bank = {"check_id": made["id"], "step_id": "s3", "subject_name": "Álgebra"}
    client.post("/api/errors", headers=ana, json=bank | {"error_type": "arithmetic"})
    round_ = client.post("/api/review/generate", headers=ana, json={"subject_name": "Álgebra"})
    assert round_.status_code == 200, round_.text
    client.post("/api/plot", headers=ana, data={"subject": "general"}, files=selection())
    client.post(f"{url}/steps/s3", headers=ana, data={"latex": "x = 3"})

    now = of(client, ana)
    # Every price of the list was used: an action that never charges would show here.
    assert now["total"] == 120 - sum(price.values())
    listed = {m["action"]: m["amount"] for m in now["movements"] if m["kind"] == "spent"}
    assert listed == {action: -cost for action, cost in price.items()}
    assert now["movements"][-1]["kind"] in ("gift", "monthly")
    assert "Bienvenida" in {m["note"] for m in now["movements"]}
    assert now["spent_today"] == sum(price.values()) and now["prices"] == price


def test_without_credits_the_model_is_not_asked(client, ana, provider, engine):
    for _ in range(4):
        assert review(client, ana).status_code == 200
    asked = provider.calls
    refused = review(client, ana)
    assert refused.status_code == 402
    assert "cuesta 5 y te quedan 0" in refused.json()["detail"]
    with Session(engine) as db:
        check = db.exec(select(Check)).first().id
    chat = f"/api/checks/{check}/chat"
    answer = client.post(chat, headers=ana, data={"message": "hola"}, files=selection())
    assert answer.status_code == 402 and provider.calls == asked
    # What was already made is still there to read.
    assert client.get(f"/api/checks/{check}", headers=ana).status_code == 200


def test_a_call_that_fails_costs_nothing(client, ana, provider, engine, monkeypatch):
    made = review(client, ana).json()

    def broken(*_, **__):
        raise ProviderError("El API respondió 529: saturado")

    for method in ("extract_steps", "write_hint", "explain", "solve", "chat"):
        monkeypatch.setattr(provider, method, broken)
    assert review(client, ana).status_code == 502
    for route in ("hint", "level/2", "solve"):
        assert client.post(f"/api/checks/{made['id']}/{route}", headers=ana).status_code == 502
    chat = f"/api/checks/{made['id']}/chat"
    said = client.post(chat, headers=ana, data={"message": "¿Por qué?"})
    assert events_of(said)[-1][0] == "error"
    assert of(client, ana)["total"] == 15
    assert kinds(engine) == [("spent", -5)] + [("failed", 0)] * 5


def test_an_unforeseen_failure_also_gives_them_back(app, ana, provider, engine, monkeypatch):
    def broken(*_, **__):
        raise RuntimeError("a bug of ours")

    monkeypatch.setattr("app.api.main.verify_recognition", broken)
    quiet = TestClient(app, raise_server_exceptions=False)
    assert review(quiet, ana).status_code == 500
    assert kinds(engine) == [("failed", 0)]
    # Something that is not a picture never reached the model.
    wrong = {"image": ("x.png", b"no", "image/png")}
    client = TestClient(app)
    answer = client.post("/api/check", headers=ana, data={"subject": "general"}, files=wrong)
    assert answer.status_code == 400 and kinds(engine)[-1] == ("unused", 0)
    assert of(client, ana)["total"] == 20


def test_failing_after_the_price_was_settled_undoes_it(app, ana, engine, monkeypatch):
    def broken(*_, **__):
        raise RuntimeError("a bug of ours")

    monkeypatch.setattr("app.api.main.reindex", broken)  # the last step before keeping it
    quiet = TestClient(app, raise_server_exceptions=False)
    assert review(quiet, ana).status_code == 500
    assert kinds(engine) == [("failed", 0)] and of(quiet, ana)["total"] == 20


def test_an_answer_cut_short_is_not_charged(client, ana, provider, engine, monkeypatch):
    made = review(client, ana).json()

    def dies(*_, **__):
        yield "Primero "
        raise RuntimeError("the connection to the model broke")

    monkeypatch.setattr(provider, "chat", dies)
    quiet = TestClient(client.app, raise_server_exceptions=False)
    quiet.post(f"/api/checks/{made['id']}/chat", headers=ana, data={"message": "¿Por qué?"})
    assert kinds(engine) == [("spent", -5), ("failed", 0)]


def test_a_repeated_request_is_charged_once(client, ana, provider):
    request_id = "0b8f6c1e2a474c5d9e3f1a2b3c4d5e6f"
    answers = []
    tries = [
        threading.Thread(
            target=lambda: answers.append(review(client, ana, request_id=request_id).status_code)
        )
        for _ in range(4)
    ]
    for thread in tries:
        thread.start()
    for thread in tries:
        thread.join()
    assert answers == [200] * 4 and provider.calls == 1 and of(client, ana)["total"] == 15


def test_many_reviews_at_once_never_go_below_zero(client, ana, provider, engine):
    answers = []
    tries = [
        threading.Thread(target=lambda: answers.append(review(client, ana).status_code))
        for _ in range(10)
    ]
    for thread in tries:
        thread.start()
    for thread in tries:
        thread.join()
    assert sorted(answers) == [200] * 4 + [402] * 6
    assert of(client, ana)["total"] == 0 and provider.calls == 4


def test_thirty_at_once_do_not_wait_for_each_other(client, ana, provider, engine, monkeypatch):
    """Taking credits needs a second connection while the request holds its own."""
    with Session(engine) as db:
        user = accounts.find(db, ANA).id
    with OwnedSession(engine, user) as db:
        credits.give(db, 200)
    everybody = threading.Barrier(30)
    look = credits.Purse.hold

    def together(*args, **kwargs):
        everybody.wait(timeout=20)  # all of them holding a connection
        return look(*args, **kwargs)

    monkeypatch.setattr(credits.Purse, "hold", together)
    answers = []
    tries = [
        threading.Thread(target=lambda: answers.append(review(client, ana).status_code))
        for _ in range(30)
    ]
    for thread in tries:
        thread.start()
    for thread in tries:
        thread.join()
    assert answers == [200] * 30 and of(client, ana)["total"] == 220 - 150


def test_each_one_has_their_own(client, ana, engine, outbox):
    beto = come_in(client, engine, outbox, BETO)
    review(client, ana)
    assert of(client, ana)["total"] == 15
    theirs = of(client, beto)
    assert theirs["total"] == 20 and theirs["movements"] == []


def test_a_personal_server_has_no_credits(personal_settings, provider):
    client = TestClient(create_app(personal_settings, provider))
    assert review(client, AUTH).json()["usage"]["credits"] is None
    assert client.get("/api/credits", headers=AUTH).status_code == 404
    found = make_engine(personal_settings.resolved_database_url)
    with Session(found) as db:
        assert db.exec(select(CreditEntry)).all() == []
    found.dispose()


# --- "this review is wrong" -----------------------------------------------------


def say_wrong(client, me, check_id, **body):
    answer = client.post(f"/api/checks/{check_id}/report", headers=me, json=body)
    assert answer.status_code == 200, answer.text
    return answer.json()


def test_a_wrong_review_gives_back_all_it_cost_once(client, ana, engine):
    made = review(client, ana).json()
    client.post(f"/api/checks/{made['id']}/hint", headers=ana)
    assert of(client, ana)["total"] == 13 and not made["reported"]
    assert say_wrong(client, ana, made["id"], note="Leyó mal el 7") == {
        "refunded": 7,
        "credits": 20,
    }
    assert say_wrong(client, ana, made["id"], share=True) == {"refunded": 0, "credits": 20}
    assert client.get(f"/api/checks/{made['id']}", headers=ana).json()["reported"]
    latest = of(client, ana)["movements"][0]
    assert (latest["kind"], latest["amount"]) == ("refund", 7)


def test_what_is_given_back_has_a_limit_per_month(purse, settings, engine):
    tight = credits.Purse(engine, settings.model_copy(update={"refund_credits": 8}))
    give(tight, 5)

    def cost(ref, now=NOON):
        key = tight.hold(A, "check", ref, now=now)
        with OwnedSession(engine, A) as db:
            tight.spend(db, key)
            db.commit()

    def back(ref, now=NOON):
        with OwnedSession(engine, A) as db:
            return tight.refund(db, ref, now)

    for ref in "vwxyz":
        cost(ref)
    assert left(tight) == (0, 0)
    assert [back(ref) for ref in "zxy"] == [5, 3, 0]
    assert left(tight) == (3, 5)  # z was paid with the ones that do not expire
    # A review of a month that is over goes back into the one under way.
    january = NOON + timedelta(days=31)
    assert back("v", january) == 5 and left(tight, january) == (25, 5)


def test_out_of_credits_says_when_there_will_be_more(purse, settings, engine):
    for _ in range(4):
        spend(purse)
    with pytest.raises(credits.NotEnough, match="Se renuevan el 1 de enero"):
        purse.hold(A, "check", now=NOON)
    with OwnedSession(engine, A) as db:
        credits.set_allowance(db, settings, 0, now=NOON)
    with pytest.raises(credits.NotEnough, match=r"te quedan 0\.$"):
        purse.hold(A, "check", now=NOON)


def test_the_bank_only_uses_what_its_owner_allowed(client, ana, engine, settings, monkeypatch):
    from app import case

    monkeypatch.setattr("app.case.get_settings", lambda: settings)
    ids = [review(client, ana).json()["id"] for _ in range(2)]
    say_wrong(client, ana, ids[0], share=True)
    say_wrong(client, ana, ids[1], share=False)
    with Session(engine) as db:
        assert case._find(db, ids[0]).id == ids[0]
        with pytest.raises(case.DraftError):
            case._find(db, ids[1])


# --- the command --------------------------------------------------------------


def test_the_command_gives_credits_and_shows_what_they_cost(
    client,
    ana,
    engine,
    settings,
    monkeypatch,
    capsys,
):
    monkeypatch.setattr("app.accounts.get_settings", lambda: settings)

    def run(*args):
        code = accounts.main(list(args))
        return code, capsys.readouterr()

    review(client, ana)
    assert "Le quedan 65" in run("give", ANA, "50", "--note", "Gracias")[1].out
    assert "Le quedan 60" in run("give", ANA, "-5")[1].out
    assert "Le quedan 140" in run("plan", ANA, "100")[1].out
    assert "Recibe 20" in run("plan", ANA, "normal")[1].out
    assert of(client, ana)["total"] == 60
    for wrong in (("give", ANA, "0"), ("plan", ANA, "-3"), ("plan", ANA, "mucho")):
        assert run(*wrong)[0] == 1
    made = review(client, ana).json()["id"]
    say_wrong(client, ana, made, note="Mi secreto")
    listed = run("reports")[1].out
    assert "1 en total" in listed and "Mi secreto" not in listed and made[:8] not in listed
    say_wrong(client, ana, made, note="Leyó mal", share=True)
    assert f"{made[:8]}  Leyó mal" in run("reports")[1].out
    shown = run("usage")[1].out
    assert "check" in shown and "0.0500" in shown
    assert f"{ANA}  ·  le quedan 60  ·  costó 0.10 USD" in shown


def test_the_command_deletes_an_account_only_if_its_address_is_typed(
    client, ana, engine, settings, monkeypatch
):
    monkeypatch.setattr("app.accounts.get_settings", lambda: settings)
    monkeypatch.setattr("builtins.input", lambda _: "sí")
    assert accounts.main(["delete", ANA]) == 1
    assert client.get("/api/account", headers=ana).status_code == 200
    monkeypatch.setattr("builtins.input", lambda _: ANA)
    assert accounts.main(["delete", ANA]) == 0
    assert client.get("/api/account", headers=ana).status_code == 401
