"""Several people at once, against a real server with a simulated model (phase 6d).

    python -m tests.load                       # 10 people, 3 rounds each
    python -m tests.load --workers 1 --people 10 --model-seconds 8

Each person comes in, and then, round after round: reviews an exercise, asks
for a hint and saves a notebook, all at the same time as the rest. Nothing
reaches the real model. Says how long each thing took beyond the model itself,
and fails if anything did not end well.
"""

from __future__ import annotations

import argparse
import itertools
import os
import re
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx

PORT = int(os.environ.get("LOAD_PORT", 18911))


def serve(data: Path, workers: int, model_seconds: float, every_hard: int) -> None:
    import uvicorn
    from sqlmodel import Session

    from app import accounts, credits
    from app.api.main import create_app
    from app.config import Settings
    from app.db import make_engine
    from app.ownership import OwnedSession
    from tests.conftest import mkstep
    from tests.test_api import FakeProvider, K, R
    from tests.test_career_developments import CORRECT
    from tests.test_worker import HARD

    # What a class would send: real developments, and now and then a line that keeps
    # a verifier busy until it runs out of time.
    pages = [steps for _, steps in CORRECT.values()]
    hard = [
        mkstep("s1", "Eq(x**2, 4)", K.EQUATION, R.GIVEN),
        mkstep("s2", HARD, K.EQUATION, R.EQUIVALENT, ("s1",)),
    ]
    read = itertools.count(1)

    class Slow(FakeProvider):
        def extract_steps(self, *args):
            n = next(read)
            self.page = hard if every_hard and n % every_hard == 0 else pages[n % len(pages)]
            return super().extract_steps(*args)

        def __getattribute__(self, name):
            found = super().__getattribute__(name)
            if name not in ("extract_steps", "write_hint"):
                return found

            def slowly(*args, **kwargs):
                time.sleep(model_seconds)
                return found(*args, **kwargs)

            return slowly

    settings = Settings(
        _env_file=None,
        anthropic_api_key="x",
        accounts_enabled=True,
        data_dir=data,
        monthly_budget_usd=1e6,
        daily_credits=10**6,
        verify_workers=workers,
    )

    def mail(to, _subject, text):
        (data / f"{to}.code").write_text(re.search(r"\b\d{6}\b", text)[0])

    app = create_app(settings, Slow(), mail)
    engine = make_engine(settings.resolved_database_url)
    for n in range(100):
        email = f"p{n}@example.com"
        with Session(engine) as db:
            accounts.invite(db, email)
            user = accounts.find(db, email).id
        with OwnedSession(engine, user) as db:
            credits.give(db, 9000, "")
    uvicorn.run(app, port=PORT, log_level="warning")


def person(n: int, data: Path, rounds: int, model_seconds: float, start, took, wrong) -> None:
    from app.accounts import TERMS
    from tests.test_api import exported, png

    email = f"p{n}@example.com"
    with httpx.Client(base_url=f"http://127.0.0.1:{PORT}", timeout=300) as http:
        http.post("/api/auth/code", json={"email": email})
        code = data / f"{email}.code"
        while not (code.exists() and code.read_text()):
            time.sleep(0.05)
        entered = http.post("/api/auth/session", json={"email": email, "code": code.read_text()})
        http.headers["Authorization"] = f"Bearer {entered.json()['token']}"
        http.post("/api/account/consent", json={"version": TERMS, "adult": True})
        book = str(uuid.uuid4())

        def timed(what: str, thinking: float, send) -> dict:
            before = time.perf_counter()
            try:
                answer = send()
                body = answer.json()
                status = body.get("late_status", answer.status_code)
                body = body.get("body", body)
            except (httpx.HTTPError, ValueError) as exc:
                status, body = 0, {"detail": repr(exc)}
            took[what].append(time.perf_counter() - before - thinking)
            if status != 200:
                wrong.append((what, status, str(body)[:200]))
            return body

        start.wait()
        for turn in range(rounds):
            files = {"image": ("s.png", png(), "image/png")}
            form = {"subject": "general", "request_id": uuid.uuid4().hex}
            made = timed(
                "revisar",
                model_seconds,
                lambda files=files, form=form: http.post("/api/check", data=form, files=files),
            )
            timed(
                "guardar",
                0,
                lambda turn=turn: http.put(
                    f"/api/notebooks/{book}?base={turn}", json=exported(notebook_id=book)
                ),
            )
            if "id" in made:
                url = f"/api/checks/{made['id']}/hint"
                timed(
                    "pista", model_seconds, lambda url=url: http.post(url, data={"effort": "low"})
                )


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="python -m tests.load", description=__doc__.split("\n")[0]
    )
    parser.add_argument("--people", type=int, default=10)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--model-seconds", type=float, default=3.0)
    parser.add_argument("--hard", type=int, default=10, help="una de cada N; 0 para ninguna")
    parser.add_argument("--serve", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.serve:
        serve(args.serve, args.workers, args.model_seconds, args.hard)
        return 0

    with tempfile.TemporaryDirectory() as folder:
        data = Path(folder)
        command = [sys.executable, "-m", "tests.load", "--serve", folder]
        command += ["--workers", str(args.workers), "--model-seconds", str(args.model_seconds)]
        command += ["--hard", str(args.hard)]
        server = subprocess.Popen(command)
        took: dict[str, list[float]] = {"revisar": [], "guardar": [], "pista": []}
        wrong: list[tuple] = []
        try:
            for _ in range(120):
                try:
                    httpx.get(f"http://127.0.0.1:{PORT}/api/ping")
                    break
                except httpx.HTTPError:
                    time.sleep(0.5)
            time.sleep(6)  # the verifiers warm up in the background
            start = threading.Barrier(args.people)
            with ThreadPoolExecutor(args.people) as crowd:
                jobs = [
                    crowd.submit(
                        person, n, data, args.rounds, args.model_seconds, start, took, wrong
                    )
                    for n in range(args.people)
                ]
                for job in jobs:
                    job.result()
        finally:
            server.terminate()
            server.wait(timeout=15)
    print(f"{args.people} personas, {args.workers} verificador(es). Segundos además del modelo:")
    for what, times in took.items():
        middle, worst = statistics.median(times), max(times)
        print(f"  {what:<8} {len(times):>4} veces   mitad {middle:6.2f}   peor {worst:6.2f}")
    for problem in wrong[:10]:
        print("  FALLÓ", *problem)
    print("Todo terminó bien." if not wrong else f"{len(wrong)} fallos.")
    return 1 if wrong else 0


if __name__ == "__main__":
    raise SystemExit(main())
