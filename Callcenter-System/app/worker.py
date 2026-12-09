"""Worker: takes work from line_raw_events (process_status NULL = waiting, migration 0014) and
answers through sendGuard (DESIGN §3, §10.4).

For each job (one customer's run of messages, STRUCTURE_UX §8.1 steps 3-7):
    store the messages (text + text_redacted) and the phone found in them → decide(CustomerMessage)
    human   → stored + staff notified, no answer
    bot     → answer from the AI gateway (app/ai/client.py), asked AFTER that commit and stored
              in a second transaction; echo when AI_BASE_URL is not set
    waiting → the same answer + "เจ้าหน้าที่จะตามมาค่ะ"
then send every stored, unsent bot message of that customer (control-command acks the webhook
stored, the answer) with the job's reply token, through sendGuard only. Media the customer sent is
not downloaded: it is kept as a link (ticket_message.line_message_id, migration 0016) and opened
from LINE when staff view it (app/services/media.py). Then the customer's LINE display name is
refreshed when due (app/services/customer_profiles.py; also on follow): a failed profile call never
fails the job or delays the reply.

A sweeper thread (app/services/ticket_sweeper.py) runs every 60 s: 3-hour session end,
unclaimed-ticket alerts and notices, ticket timeout, outbox retries and, once an hour, expired staff sessions (customer data is never deleted by age: owner's order
2026-11-12).

Run from the project root, next to the web app:

    python -m app.worker

Env (all optional): WORKER_THREADS=4, WORKER_LEASE_S=300, WORKER_POLL_S=5, WORKER_MAX_ATTEMPTS=3,
AI_* (app/ai/client.py)

While the AI is searching, the customer sees LINE's loading animation (no "กำลังค้นหา" message
since 2026-11-27): 60 s at a time, sent again every 55 s until the answer or the apology.

Wakes on NOTIFY from the webhook and also polls every WORKER_POLL_S seconds in case a
notification is missed. Logs carry ids and counts only, never message text, names or LINE user
ids (the `httpx` logger is kept at WARNING: its request lines carry the profile URL).
"""

from __future__ import annotations

import logging
import os
import signal
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path

import psycopg
from dotenv import load_dotenv

from app.ai import images as ai_images
from app.ai.client import AiClient, AiError, load_ai_client
from app.db import close_pool, connect, database_url, open_pool
from app.gateway_client import GatewayClient, check_config as check_gateway, close_shared as close_gateway
from app.line.client import LineApiError
from app.privacy.crypto import FieldCipher, load_cipher
from app.repositories.store import active_stores, slug_of
from app.repositories.event_queue import Job, claim_next, finish, give_back, reclaim_expired
from app.repositories.raw_events import NOTIFY_CHANNEL
from app.services import outbox, ticket_sweeper
from app.repositories.messages import Outbound
from app.services.customer_flow import AiRequest, prepare_job, store_ai_answer
from app.services.customer_profiles import ProfileFetcher
from app.services.secrets import EnvSecretProvider, SecretProvider
from app.services.send_guard import SendGuard

ROOT = Path(__file__).resolve().parents[1]
log = logging.getLogger("line_chat.worker")

LOADING_SECONDS = 60  # LINE's largest value (5, 10 … 60)
# A 2nd call while it still shows replaces the time left (LINE docs), so 5 s before it runs out
# keeps it on without a gap.
LOADING_EVERY_S = 55.0


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name) or default)
    except ValueError:
        raise SystemExit(f"{name} must be a whole number") from None


class _ReplyToken:
    """The job's reply token: one LINE call may use it, every later message is a push."""

    def __init__(self, value: str | None, expires_at: datetime | None) -> None:
        self._value, self._expires_at = value, expires_at
        self._lock = threading.Lock()

    def take(self) -> tuple[str | None, datetime | None]:
        with self._lock:
            value, expires_at = self._value, self._expires_at
            self._value = self._expires_at = None
            return value, expires_at


def _add(total: outbox.Delivery, part: outbox.Delivery) -> None:
    total.sent += part.sent
    total.failed += part.failed
    total.dropped += part.dropped
    total.retry += part.retry


class Worker:
    def __init__(
        self,
        guard: SendGuard,
        cipher: FieldCipher,
        profiles: ProfileFetcher,
        ai: AiClient | None,
        *,
        threads: int,
        lease: timedelta,
        poll_s: int,
        max_attempts: int,
        loading_every_s: float = LOADING_EVERY_S,
        line_clients: dict[str, GatewayClient] | None = None,
    ):
        self.guard = guard
        self.line_clients = line_clients or {}  # IM: customer images for the AI, through ④
        self.cipher = cipher
        self.profiles = profiles
        self.ai = ai  # None = echo (AI_BASE_URL not set)
        self.loading_every_s = loading_every_s  # shorter only in tests
        self.threads = threads
        self.lease = lease
        self.poll_s = poll_s
        self.max_attempts = max_attempts
        self.stop = threading.Event()
        self.wake = threading.Event()

    # one job -----------------------------------------------------------------
    def handle(self, job: Job) -> None:
        if job.event_type != "message" or job.line_user_id is None:
            # follow / unfollow were handled by the webhook in its transaction; others get no answer
            with connect() as conn:
                finish(conn, job, status="skipped")
            log.info("store=%s job rows=%s type=%s skipped (no answer)", slug_of(job.store_id), list(job.ids),
                     job.event_type)
            if job.event_type == "follow" and job.line_user_id is not None:
                self.profiles.refresh_line_user(job.store_id, job.line_user_id)  # never raises
            return
        try:
            with connect() as conn:
                prepared = prepare_job(conn, job, self.cipher, ai_enabled=self.ai is not None)
        except psycopg.OperationalError as exc:  # DB unreachable: try the job again later
            with connect() as conn:
                status = give_back(conn, job, f"db: {exc.__class__.__name__}", self.max_attempts)
            log.warning("store=%s job rows=%s db error -> %s", slug_of(job.store_id), list(job.ids), status)
            return
        # Committed: the messages are stored before anything is sent (§9.1 #8).
        token = _ReplyToken(job.reply_token, job.reply_token_expires_at)
        result = outbox.Delivery()
        if prepared.ai is not None:
            if prepared.outbound:  # control-command acks first, they need no AI
                _add(result, self.deliver(prepared.outbound, token))
            outbound = self.answer_with_ai(prepared.ai, job.line_user_id)
        else:
            outbound = prepared.outbound
        _add(result, self.deliver(outbound, token))
        with connect() as conn:
            finish(conn, job, status="done", error=f"retry pending: {result.retry}" if result.retry else None)
        log.info(
            "store=%s job rows=%s coalesced=%d conversation=%s status=%s stored=%d phone=%s %s",
            slug_of(job.store_id),
            list(job.ids),
            len(job.ids) - 1,
            prepared.conversation_id,
            prepared.status,
            prepared.stored,
            "yes" if prepared.phone_captured else "no",
            result,
        )
        # After the reply and the job's end: the LINE name, only when due (a cheap SELECT first); never raises.
        if prepared.customer_id is not None:
            self.profiles.refresh_if_due(job.store_id, prepared.customer_id)

    def deliver(self, rows: list[Outbound], token: _ReplyToken) -> outbox.Delivery:
        if not rows:
            return outbox.Delivery()
        reply_token, expires_at = token.take()
        return outbox.deliver(self.guard, rows, reply_token=reply_token, reply_token_expires_at=expires_at)

    def answer_with_ai(self, request: AiRequest, line_user_id: str) -> list[Outbound]:
        """Ask the AI outside any transaction, then store the answer (or the apology) in a new
        one; returns it claimed, for the caller to send. A DB error here leaves no answer; the
        customer can type again.

        Product search takes minutes: while the AI thinks, a thread keeps LINE's loading
        animation on (see show_loading). Nothing is sent as text, so the answer still gets the
        reply token while it is valid, otherwise it goes by push."""
        assert self.ai is not None
        stop = threading.Event()
        lock = threading.Lock()  # held during a loading call: none can start after the AI is done
        loading = threading.Thread(target=self.show_loading, args=(request, line_user_id, stop, lock),
                                   name=f"loading-{request.conversation_id}", daemon=True)
        loading.start()
        chat = request.messages
        if request.images:  # IM: fetched now, in memory only, dropped with `chat`
            urls = ai_images.fetch(self.line_clients.get(request.store_id), request.images)
            chat = ai_images.attach(chat, urls)
        try:
            answer: str | None = self.ai.chat(chat)
        except AiError as exc:
            log.warning("conversation=%s ai failed: %s", request.conversation_id, exc)
            answer = None
        finally:
            stop.set()
            with lock:  # waits for a loading call in flight (LOADING_TIMEOUT at most)
                pass
        try:
            with connect() as conn:
                return store_ai_answer(conn, request, answer)
        except psycopg.Error as exc:
            log.error("conversation=%s ai answer not stored: %s", request.conversation_id, exc.__class__.__name__)
            return []

    def show_loading(self, request: AiRequest, line_user_id: str, stop: threading.Event,
                     lock: threading.Lock) -> None:
        """LINE's loading animation, LOADING_SECONDS at a time, again every loading_every_s
        until `stop`. Stops for good when sendGuard drops it (kill switch, staff took the chat)
        or LINE refuses it (400); a network error, 429 or 5xx is tried again next round.
        Runs in its own thread: an error here never touches the answer."""
        rounds = 0
        while True:
            with lock:
                if stop.is_set():
                    return
                try:
                    sent = self.guard.show_loading(store_id=request.store_id, to=line_user_id,
                                                   conversation_id=request.conversation_id,
                                                   seconds=LOADING_SECONDS)
                except LineApiError as exc:
                    log.warning("conversation=%s loading failed: %s", request.conversation_id, exc)
                    if not exc.retryable:
                        return
                except (psycopg.Error, ValueError) as exc:
                    log.warning("conversation=%s loading not sent: %s", request.conversation_id,
                                exc.__class__.__name__)
                    return
                else:
                    if not sent.sent:
                        log.info("conversation=%s loading stopped: %s", request.conversation_id,
                                 sent.drop_reason)
                        return
                    rounds += 1
                    if rounds > 1:
                        log.info("conversation=%s loading round %d", request.conversation_id, rounds)
            if stop.wait(self.loading_every_s):
                return

    # loops -------------------------------------------------------------------
    def work_loop(self) -> None:
        while not self.stop.is_set():
            try:
                with connect() as conn:
                    job = claim_next(conn, self.lease)
            except psycopg.Error as exc:
                log.error("claim failed: %s", exc.__class__.__name__)
                self.stop.wait(self.poll_s)
                continue
            if job is None:
                self.wake.wait(self.poll_s)
                self.wake.clear()
                continue
            try:
                self.handle(job)
            except Exception:  # keep the thread alive; the lease brings the rows back
                log.exception("job rows=%s crashed", list(job.ids))

    def listen_loop(self) -> None:
        """NOTIFY from the webhook wakes the workers; reconnects if the connection drops."""
        while not self.stop.is_set():
            try:
                with psycopg.connect(database_url(), autocommit=True, connect_timeout=5) as conn:
                    conn.execute(f"LISTEN {NOTIFY_CHANNEL}")
                    self.wake.set()  # catch up on anything stored while we were away
                    while not self.stop.is_set():
                        for _ in conn.notifies(timeout=1.0):
                            self.wake.set()
            except psycopg.Error as exc:
                log.warning("listen connection lost (%s), retrying", exc.__class__.__name__)
                self.stop.wait(self.poll_s)

    def reclaim_loop(self) -> None:
        while not self.stop.wait(30):
            try:
                with connect() as conn:
                    moved = reclaim_expired(conn, self.lease, self.max_attempts)
            except psycopg.Error as exc:
                log.error("reclaim failed: %s", exc.__class__.__name__)
                continue
            for row_id, status in moved:
                log.warning("row=%s lease expired -> %s", row_id, status)
            if moved:
                self.wake.set()

    def sweep_loop(self) -> None:
        """Tickets and sessions on a timer (STRUCTURE_UX §6.1 #5-6); each step logs its own errors."""
        while not self.stop.wait(ticket_sweeper.SWEEP_EVERY_S):
            ticket_sweeper.sweep(self.guard)

    def run(self) -> None:
        loops = [threading.Thread(target=self.listen_loop, name="listen", daemon=True),
                 threading.Thread(target=self.reclaim_loop, name="reclaim", daemon=True),
                 threading.Thread(target=self.sweep_loop, name="sweep", daemon=True)]
        loops += [threading.Thread(target=self.work_loop, name=f"work-{i}", daemon=True) for i in range(self.threads)]
        for t in loops:
            t.start()
        log.info("worker started: %d thread(s), lease %ss", self.threads, int(self.lease.total_seconds()))
        while not self.stop.is_set():
            time.sleep(0.5)
        for t in loops:
            t.join(timeout=15)
        log.info("worker stopped")


def load_clients(provider: SecretProvider | None = None) -> dict[str, GatewayClient]:
    """Store code -> LINE through ④ (ขั้น 1: the worker holds no LINE token; ④ does)."""
    check_gateway()  # fails fast without LINE_GATEWAY_TOKEN
    with connect() as conn:
        stores = active_stores(conn)
    return {s.store: GatewayClient(s.line_channel_ref) for s in stores}


def main() -> None:
    from app.logging_setup import setup_logging

    load_dotenv(ROOT / ".env")
    log_file = setup_logging("worker", "%(asctime)s %(levelname)s %(threadName)s %(message)s")
    if log_file:
        log.info("logging to %s", log_file)
    provider = EnvSecretProvider()
    cipher = load_cipher(provider)  # fails fast without the PII keys (DESIGN §5, §6)
    clients = load_clients(provider)
    profiles = ProfileFetcher(clients, cipher)
    log.info("loaded %d active store(s), PII key v%d", len(clients), cipher.key_version)
    ai = load_ai_client()  # fails fast on a bad AI_* value
    threads = _env_int("WORKER_THREADS", 4)
    lease_s = _env_int("WORKER_LEASE_S", 300)
    if ai is None:
        log.warning("AI_BASE_URL not set: answering with echo")
    else:
        cfg = ai.config
        log.info("AI on: model %s, %d at once, timeout %ss, key %s", cfg.model, cfg.concurrency,
                 cfg.timeout_s, "set" if cfg.api_key else "NOT SET")
        # A job must finish inside its lease, or another thread runs it again (a 2nd AI call).
        # + the customer images fetched for the AI first (IM)
        need = cfg.queue_wait_s + cfg.timeout_s + ai_images.FETCH_BUDGET_S + 30
        if lease_s < need:
            raise SystemExit(
                f"WORKER_LEASE_S={lease_s} is too short for AI_QUEUE_WAIT_S + AI_TIMEOUT_S + "
                f"image fetch {int(ai_images.FETCH_BUDGET_S)} + 30 = {int(need)}"
            )
        if threads <= cfg.concurrency:
            log.warning("WORKER_THREADS=%d <= AI_CONCURRENCY=%d: while every thread waits for the AI, "
                        "no other customer's message (even to staff) is handled", threads, cfg.concurrency)
    worker = Worker(
        SendGuard(clients),
        cipher,
        profiles,
        ai,
        threads=threads,
        lease=timedelta(seconds=lease_s),
        poll_s=_env_int("WORKER_POLL_S", 5),
        max_attempts=_env_int("WORKER_MAX_ATTEMPTS", 3),
        line_clients=clients,
    )

    def _stop(*_: object) -> None:
        log.info("stopping (finishing jobs in progress)")
        worker.stop.set()
        worker.wake.set()

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)
    # one connection per work thread + reclaim + sweep (LISTEN keeps its own, app/db.py)
    open_pool("line_chat_worker", max_size=threads + 2)
    try:
        worker.run()
    finally:
        close_pool()
        for client in clients.values():
            client.close()
        close_gateway()
        if ai is not None:
            ai.close()


if __name__ == "__main__":
    main()
