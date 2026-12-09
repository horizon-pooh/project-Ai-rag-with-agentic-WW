"""WebNotifier: Postgres LISTEN staff_events → every open SSE stream (DESIGN §10 step 5).

One background thread holds a dedicated LISTEN connection (sync psycopg, DESIGN §1) and fans
each notification out to per-client asyncio queues on the event loop. No replay: when the
LISTEN connection was lost, events may have been missed, so every client is told to
reconnect, and the web refetches its lists after each reconnect (API_CONTRACT "Live events").
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
from collections.abc import Callable
from dataclasses import dataclass, field

import psycopg

from app.db import database_url
from app.repositories.staff_events import CHANNEL, EVENTS

log = logging.getLogger("line_chat.web_notifier")

QUEUE_SIZE = 256  # per client; a client this far behind is disconnected and refetches

# Item on a client queue: (event name, ids) or None = "end the stream, reconnect".
Item = tuple[str, dict[str, int | str]] | None


@dataclass(eq=False)
class Subscriber:
    loop: asyncio.AbstractEventLoop
    queue: asyncio.Queue[Item] = field(default_factory=lambda: asyncio.Queue(QUEUE_SIZE))

    def offer(self, item: Item) -> None:
        """Runs on the event loop thread."""
        try:
            self.queue.put_nowait(item)
        except asyncio.QueueFull:
            # Too slow to keep up: drop its backlog and end its stream; it reconnects and refetches.
            while not self.queue.empty():
                self.queue.get_nowait()
            self.queue.put_nowait(None)


def _is_id(key: str, value: object) -> bool:
    """Whole-number ids, plus `store_id`: the store code (text since migration 0014, e.g. "S017")."""
    if key == "store_id":
        return isinstance(value, str) and 0 < len(value) <= 16
    return isinstance(value, int) and not isinstance(value, bool)


def parse_payload(raw: str) -> tuple[str, dict[str, int | str]] | None:
    """`{"event": "...", "<x>_id": 1, "store_id": "S017"}` → (event, ids). Anything else, or
    non-id values, is ignored."""
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get("event") not in EVENTS:
        return None
    ids = {k: v for k, v in data.items() if k != "event" and _is_id(k, v)}
    return data["event"], ids


class WebNotifier:
    def __init__(self, conninfo: Callable[[], str] = database_url, retry_s: float = 5.0) -> None:
        self._conninfo = conninfo
        self._retry_s = retry_s
        self._subs: set[Subscriber] = set()
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # SSE side (event loop) -----------------------------------------------------------------
    def subscribe(self) -> Subscriber:
        sub = Subscriber(loop=asyncio.get_running_loop())
        with self._lock:
            self._subs.add(sub)
        return sub

    def unsubscribe(self, sub: Subscriber) -> None:
        with self._lock:
            self._subs.discard(sub)

    @property
    def client_count(self) -> int:
        with self._lock:
            return len(self._subs)

    # LISTEN side (background thread) -------------------------------------------------------
    def start(self) -> None:
        self._thread = threading.Thread(target=self._listen_loop, name="web-notifier", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self.publish(None)
        if self._thread is not None:
            self._thread.join(timeout=5)

    def publish(self, item: Item) -> None:
        with self._lock:
            subs = list(self._subs)
        for sub in subs:
            try:
                sub.loop.call_soon_threadsafe(sub.offer, item)
            except RuntimeError:  # its event loop is closed (shutdown)
                self.unsubscribe(sub)

    def _listen_loop(self) -> None:
        """Same shape as Worker.listen_loop: reconnect after any connection loss."""
        lost = False
        while not self._stop.is_set():
            try:
                with psycopg.connect(self._conninfo(), autocommit=True, connect_timeout=5) as conn:
                    conn.execute(f"LISTEN {CHANNEL}")
                    if lost:
                        log.info("listen reconnected; asking %d client(s) to reconnect", self.client_count)
                        self.publish(None)
                        lost = False
                    while not self._stop.is_set():
                        for note in conn.notifies(timeout=1.0):
                            self._handle(note.payload)
            except psycopg.Error as exc:
                lost = True
                log.warning("listen connection lost (%s), retrying", exc.__class__.__name__)
                self._stop.wait(self._retry_s)

    def _handle(self, payload: str) -> None:
        parsed = parse_payload(payload)
        if parsed is None:
            log.warning("ignored a %s notification that is not a known event (%d bytes)", CHANNEL, len(payload))
            return
        self.publish(parsed)
