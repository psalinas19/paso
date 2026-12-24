"""Slow answers must survive a proxy that drops silent connections."""

from __future__ import annotations

import json
import time

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient

from app.api.keepalive import KeepAlive


@pytest.fixture
def client():
    app = FastAPI()
    app.add_middleware(KeepAlive, patience=0.1, every=0.05)

    @app.post("/work")
    def work(seconds: float = 0.0, fail: int = 0, crash: bool = False):
        time.sleep(seconds)
        if crash:
            raise RuntimeError("boom")
        if fail:
            raise HTTPException(fail, "Se alcanzó el límite.")
        return {"ok": "sí"}

    @app.post("/chat")
    def chat():
        def events():
            yield 'event: delta\ndata: {"text": "a"}\n\n'
            time.sleep(0.2)
            yield "event: done\ndata: {}\n\n"

        return StreamingResponse(events(), media_type="text/event-stream")

    return TestClient(app, raise_server_exceptions=False)


def test_a_quick_answer_is_untouched(client):
    good, bad = client.post("/work"), client.post("/work", params={"fail": 402})
    assert (good.status_code, good.json()) == (200, {"ok": "sí"})
    assert (bad.status_code, bad.json()) == (402, {"detail": "Se alcanzó el límite."})


def test_a_slow_answer_shows_signs_of_life_and_carries_its_status_inside(client):
    slow = client.post("/work", params={"seconds": 0.35})
    assert slow.status_code == 200 and slow.text.startswith("   ")  # several, not just one
    assert slow.json() == {"late_status": 200, "body": {"ok": "sí"}}

    failed = client.post("/work", params={"seconds": 0.2, "fail": 502}).json()
    assert failed == {"late_status": 502, "body": {"detail": "Se alcanzó el límite."}}
    crashed = client.post("/work", params={"seconds": 0.2, "crash": True}).json()
    assert crashed["late_status"] == 500


def test_a_chat_that_is_thinking_sends_comments_between_events(client):
    text = client.post("/chat").text
    assert ": sigo aqui\n\n" in text
    events = [b for b in text.split("\n\n") if b.startswith("event:")]
    assert [json.loads(b.split("data: ")[1]) for b in events] == [{"text": "a"}, {}]
