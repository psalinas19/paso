"""Keep a slow answer's connection open.

A careful solution can take the model more than a minute, and nothing travels
meanwhile. Proxies read that silence as a dead connection -- Fly's cuts it at
60 s -- so the work was finished, stored and paid for, and the notebook saw a
network error.

A request that is still being worked on after a few seconds gets its response
opened early and fed whitespace, which JSON ignores. The status line has left
by then, so the real one travels inside: {"late_status": 502, "body": {...}}.
Quick answers are untouched. A chat stream gets comments, which SSE ignores.
"""

from __future__ import annotations

import asyncio
from typing import Any

#: Seconds of silence before a pending answer is opened, and between signs of life after that.
PATIENCE = 20.0
EVERY = 15.0


class KeepAlive:
    def __init__(self, app: Any, patience: float = PATIENCE, every: float = EVERY) -> None:
        self.app = app
        self.patience = patience
        self.every = every

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] != "http" or scope["method"] != "POST":
            await self.app(scope, receive, send)
            return

        messages: asyncio.Queue[dict | None] = asyncio.Queue()

        async def steady() -> dict:
            # That the client left is kept from the app: Starlette would cancel a
            # chat half way, and an answer already paid for would not be stored.
            message = await receive()
            if message["type"] == "http.disconnect":
                await asyncio.Event().wait()
            return message

        async def work() -> None:
            try:
                await self.app(scope, steady, messages.put)
            finally:
                await messages.put(None)  # nothing else is coming

        task = asyncio.create_task(work())
        try:
            try:
                first = await asyncio.wait_for(messages.get(), self.patience)
            except TimeoutError:
                await self._late(messages, task, send)
            else:
                await self._relay(first, messages, send)
        finally:
            # Also when the client left: what was paid for still gets stored.
            await task

    async def _relay(self, message: dict | None, messages: asyncio.Queue, send: Any) -> None:
        stream = message is not None and any(
            name == b"content-type" and value.startswith(b"text/event-stream")
            for name, value in message.get("headers", [])
        )
        while message is not None:
            await send(message)
            while True:
                try:
                    message = await asyncio.wait_for(messages.get(), self.every if stream else None)
                    break
                except TimeoutError:
                    # Each event is sent whole, so this always falls between two.
                    await send(_body(b": sigo aqui\n\n", more=True))

    async def _late(self, messages: asyncio.Queue, task: asyncio.Task, send: Any) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"cache-control", b"no-store"),
                ],
            }
        )
        await send(_body(b" ", more=True))
        status, parts = 500, []
        while True:
            try:
                message = await asyncio.wait_for(messages.get(), self.every)
            except TimeoutError:
                await send(_body(b" ", more=True))
                continue
            if message is None:
                break
            if message["type"] == "http.response.start":
                status = message["status"]
            else:
                parts.append(message.get("body", b""))
        body = b"".join(parts)
        if not body or (task.done() and task.exception()):
            status, body = 500, b'{"detail": null}'
        await send(_body(b'{"late_status": %d, "body": %b}' % (status, body), more=False))


def _body(data: bytes, *, more: bool) -> dict:
    return {"type": "http.response.body", "body": data, "more_body": more}
