"""Several verifiers, so one hard exercise does not make everybody wait.

A verifier is a process with SymPy loaded, and answers one question at a time.
Whoever needs one borrows it for a whole exercise. The one given back last goes
out first: on a quiet server it is always the same one.
"""

from __future__ import annotations

import queue
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager

from app.verification.worker import TimeoutWorker


class VerifierPool:
    def __init__(self, size: int, timeout_seconds: float) -> None:
        self._all = [TimeoutWorker(timeout_seconds) for _ in range(size)]
        self._free: queue.LifoQueue[TimeoutWorker] = queue.LifoQueue()
        for worker in self._all:
            self._free.put(worker)

    @contextmanager
    def borrow(self) -> Iterator[TimeoutWorker]:
        worker = self._free.get()
        try:
            yield worker
        finally:
            self._free.put(worker)

    def warm(self, work: Callable[[TimeoutWorker], object]) -> None:
        """Use each of them once, in the background: loading SymPy takes seconds."""

        def one(worker: TimeoutWorker) -> None:
            try:
                work(worker)
            finally:
                self._free.put(worker)

        # All taken before any goes back, or the same one would be warmed twice.
        for worker in [self._free.get() for _ in self._all]:
            threading.Thread(target=one, args=(worker,), daemon=True).start()

    def close(self) -> None:
        for worker in self._all:
            worker.close()
