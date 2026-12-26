"""What a request may bring, decided before reading it.

FastAPI reads a whole body into memory before asking who sent it. So anything
larger than a question has to show first that it comes from someone who may be
here, and nothing larger than a notebook gets in at all.
"""

from __future__ import annotations

import json
import threading
import time
from collections import deque
from collections.abc import Callable
from typing import Any

from starlette.concurrency import run_in_threadpool

#: Up to here nobody is asked anything: an email, a code, a chat message.
SMALL_BYTES = 64 * 1024
#: The largest thing the app sends is a notebook (64 MB), with room for the form around it.
MAX_BODY_BYTES = 66 * 1024 * 1024


class BodyLimit:
    def __init__(self, app: Any, allowed: Callable[[str], bool], most: int = MAX_BODY_BYTES):
        self.app = app
        self.allowed = allowed
        self.most = most

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            await self.app(scope, receive, send)
            return
        headers = dict(scope["headers"])
        declared = headers.get(b"content-length", b"")
        # Without a length there is no knowing how much is coming: treated as large.
        size = int(declared) if declared.isdigit() else self.most
        if size > self.most:
            return await _refuse(send, 413, "Es demasiado grande para mandarlo de una vez.")
        if size > SMALL_BYTES or not declared.isdigit():
            token = headers.get(b"authorization", b"").decode("latin-1")
            token = token.removeprefix("Bearer ").strip()
            if not await run_in_threadpool(self.allowed, token):
                return await _refuse(send, 401, "Tu sesión se cerró. Vuelve a entrar.")

        got = 0

        async def counted() -> dict:
            nonlocal got
            message = await receive()
            got += len(message.get("body", b""))
            if got > self.most:
                # More than it said, or it never said: cut off, not kept in memory.
                # An error and not a disconnect, which KeepAlive waits out.
                raise ValueError("body too large")
            return message

        await self.app(scope, counted, send)


class PlainAnswers:
    """What the browser must not do with an answer: guess its type, or keep it."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        async def careful(message: dict) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers.append((b"x-content-type-options", b"nosniff"))
                if not any(name.lower() == b"cache-control" for name, _ in headers):
                    headers.append((b"cache-control", b"no-store"))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, careful)


async def _refuse(send: Any, status: int, detail: str) -> None:
    body = json.dumps({"detail": detail}).encode()
    headers = [
        (b"content-type", b"application/json"),
        (b"content-length", str(len(body)).encode()),
        # What is still on its way is not worth waiting for.
        (b"connection", b"close"),
    ]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


class Crowd:
    """How often the open routes answer the same address. In memory: a restart forgets.

    Generous on purpose, since a whole campus can share one address. What protects
    a code is the limits of each account (app/accounts.py); this one keeps a single
    machine from trying them on everybody, or locking people out of theirs."""

    WINDOW = 3600.0

    def __init__(self, most: int, clock: Callable[[], float] = time.monotonic) -> None:
        self.most = most
        self.clock = clock
        self._seen: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def lets(self, address: str) -> bool:
        now = self.clock()
        with self._lock:
            if len(self._seen) > 10_000:
                self._seen = {a: t for a, t in self._seen.items() if t[-1] > now - self.WINDOW}
            times = self._seen.setdefault(address, deque())
            while times and times[0] <= now - self.WINDOW:
                times.popleft()
            if len(times) >= self.most:
                return False
            times.append(now)
            return True
