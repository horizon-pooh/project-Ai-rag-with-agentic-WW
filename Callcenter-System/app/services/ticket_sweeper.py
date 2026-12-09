"""Timed work for tickets and sessions; the worker runs `sweep` every SWEEP_EVERY_S (STRUCTURE_UX §6.1).

One pass:
    1. end `bot` conversations silent longer than 3 h (DESIGN §3; open_live also checks lazily)
    2. tickets `open` past store.unclaimed_alert_minutes → `ticket_overdue` to the web, once
    3. the same tickets → one "ยังรออยู่" message to the customer with the store phone and the
       "คุยกับ AI" exit (§6.1 #5), only inside business hours (outside them the customer was
       already told when staff answer; the notice goes out once the store opens)
    4. tickets with no activity for store.ticket_timeout_minutes → TicketTimeout through the
       state core (closed, back to bot, customer told)
    5. outbox: retry unsent messages, give up on old ones
    6. data retention, about once an hour, batch after batch within a time budget (every sweep
       while a backlog is left): staff sessions that expired more than 7 days ago are deleted,
       and wrong-password tries older than LOGIN_WINDOW_MINUTES (login_attempts, 0019).
       Customer data (LINE events, message text) is not deleted by age: RAW_EVENT_KEEP and
       MESSAGE_TEXT_KEEP are None until a retention period is decided

Each ticket is handled in its own short transaction, so one bad row does not stop the pass.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any

import psycopg

from app.core.handoff import TicketTimeout, decide
from app.db import connect
from app.auth.throttle import window_from_env as login_window
from app.repositories import conversations, login_attempts, messages, raw_events, staff_sessions, tickets
from app.repositories.staff_events import notify_staff
from app.line.replies import ReplyContext
from app.services import outbox
from app.services.customer_flow import apply_on_ticket, queue_reply, reply_context
from app.services.send_guard import SendGuard

log = logging.getLogger("line_chat.sweeper")

SWEEP_EVERY_S = 60
OUTBOX_GRACE = timedelta(seconds=60)  # the customer's own job gets this long to use its reply token
OUTBOX_MAX_AGE = timedelta(minutes=15)  # older unsent messages are marked failed, not sent late
OUTBOX_MAX_ATTEMPTS = 5

# Data retention (STRUCTURE_UX §9.2). Changing a period is a policy decision (DPO), not tuning.
# A pass runs batch after batch (each its own short transaction, never one huge delete) until
# a table is clean or its time budget is spent. With a backlog left, the next pass comes on the
# next sweep (SWEEP_EVERY_S) instead of an hour later, so retention keeps up with any volume
# while the rest of the sweep (timeouts, outbox) still runs every minute.
RETENTION_EVERY_S = 3600
RETENTION_BATCH = 5000  # rows per batch
RETENTION_TABLE_BUDGET_S = 10.0  # per table per pass
# Customer data is never deleted by age (owner's order, 2026-11-12): None = keep for good.
# Only an erasure request removes it (scripts/erase_customer.py). Set a timedelta again only when
# the owner and the DPO have decided a retention period.
RAW_EVENT_KEEP: timedelta | None = None  # was 90 days
MESSAGE_TEXT_KEEP: timedelta | None = None  # was 12 months
STAFF_SESSION_KEEP = timedelta(days=7)  # after it expired; staff login data, not customer data
# Ticket numbers AA00001..ZZ99999 (migration 0018) run out at id 57,599,424; past that a new
# ticket opens with ticket_no NULL. Warn from 90 % so the format is widened (a migration) in time.
TICKET_NO_LAST = 24 * 24 * 99_999  # 57,599,424 = ZZ99999
TICKET_NO_WARN_AT = TICKET_NO_LAST * 9 // 10
TICKET_NO_EVERY_S = 3600
_ticket_no_last = 0.0
_retention_last = 0.0  # time.monotonic() of the last pass in this process
_retention_backlog = False  # the last pass stopped on its time budget: run again next sweep


def _deliver_claimed(guard: SendGuard, message_ids: list[int]) -> outbox.Delivery:
    if not message_ids:
        return outbox.Delivery()
    with connect() as conn:
        rows = messages.claim_by_ids(conn, message_ids)
    return outbox.deliver(guard, rows)


def _step(name: str, fn, *args) -> None:  # type: ignore[no-untyped-def]
    try:
        fn(*args)
    except psycopg.Error as exc:
        log.error("sweep %s failed (%s)", name, exc.__class__.__name__)
    except Exception:
        log.exception("sweep %s crashed", name)


def close_sessions() -> None:
    with connect() as conn:
        closed = conversations.close_stale_sessions(conn)
    if closed:
        log.info("sweep closed %d silent bot conversation(s)", closed)


def overdue() -> None:
    with connect() as conn:
        due = tickets.overdue_unnotified(conn)
    for ticket_id in due:
        with connect() as conn:
            if tickets.mark_overdue(conn, ticket_id):
                log.info("ticket=%s overdue (unclaimed)", ticket_id)


def waiting_notices(guard: SendGuard) -> None:
    with connect() as conn:
        due = tickets.waiting_notice_due(conn)
    contexts: dict[str, ReplyContext] = {}
    now = datetime.now(timezone.utc)
    for row in due:
        _step(f"waiting_notice ticket={row['ticket_id']}", _waiting_notice, guard, row, contexts, now)


def _waiting_notice(guard: SendGuard, row: dict, contexts: dict[str, ReplyContext], now: datetime) -> None:
    ticket_id, store_id = row["ticket_id"], row["store_id"]
    reply_id = None
    with connect() as conn:
        if store_id not in contexts:
            contexts[store_id] = reply_context(conn, store_id, now=now)
        ctx = contexts[store_id]
        if not ctx.open_now:
            return
        state = tickets.lock_state_by_ticket(conn, ticket_id, store_id=None)  # lock order: conv, ticket
        if state is None or state.view.status != "waiting" or not tickets.mark_waiting_notice(conn, ticket_id):
            return
        reply_id = queue_reply(
            conn,
            store_id=store_id,
            conversation_id=state.conversation_id,
            ticket_id=ticket_id,
            key="still_waiting",
            dedupe_key=f"notice:ticket:{ticket_id}:still_waiting",
            claim=True,
            ctx=ctx,
        )
    result = _deliver_claimed(guard, [reply_id])
    log.info("ticket=%s still-waiting notice: %s", ticket_id, result)


def timeouts(guard: SendGuard) -> None:
    with connect() as conn:
        due = tickets.timeout_due(conn)
    for ticket_id in due:
        _step(f"timeout ticket={ticket_id}", _timeout, guard, ticket_id)


def _timeout(guard: SendGuard, ticket_id: int) -> None:
    reply_id = None
    with connect() as conn:
        state = tickets.lock_state_by_ticket(conn, ticket_id, store_id=None)
        if state is None or state.view.status == "bot" or not tickets.still_timed_out(conn, ticket_id):
            return
        decision = decide(state.view, TicketTimeout())
        reply_id = apply_on_ticket(conn, state, decision, actor_type="system")
    result = _deliver_claimed(guard, [reply_id] if reply_id else [])
    log.info("ticket=%s closed by timeout: %s", ticket_id, result)


def flush_outbox(guard: SendGuard) -> None:
    with connect() as conn:
        expired = messages.expire_unsent(conn, max_age=OUTBOX_MAX_AGE, max_attempts=OUTBOX_MAX_ATTEMPTS)
        for message_id in expired:
            ticket_id = tickets.record_send_failed(conn, message_id)
            if ticket_id is not None:
                notify_staff(conn, "ticket_message", ticket_id=ticket_id, message_id=message_id)
    if expired:
        log.warning("outbox gave up on %d message(s): %s", len(expired), expired)
    with connect() as conn:
        rows = messages.claim_stale(conn, grace=OUTBOX_GRACE)
    if rows:
        log.info("outbox retry %d message(s): %s", len(rows), outbox.deliver(guard, rows))


def _drain(batch: Callable[[], int], batch_size: int, budget_s: float) -> tuple[int, bool]:
    """Run `batch` until it returns fewer than `batch_size` rows (table clean) or `budget_s` is
    spent. Returns (rows handled, backlog left)."""
    deadline = time.monotonic() + budget_s
    total = 0
    while True:
        n = batch()
        total += n
        if n < batch_size:
            return total, False
        if time.monotonic() >= deadline:
            return total, True


def _db_batch(fn: Callable[..., int], **kwargs: Any) -> Callable[[], int]:
    def run() -> int:
        with connect() as conn:  # one short transaction per batch
            return fn(conn, **kwargs)
    return run


def data_retention() -> None:
    """At most every RETENTION_EVERY_S, or on the next sweep while a backlog is left. Each table
    drains in batches within its own time budget (see RETENTION_TABLE_BUDGET_S)."""
    global _retention_last, _retention_backlog
    if not _retention_backlog and _retention_last and time.monotonic() - _retention_last < RETENTION_EVERY_S:
        return
    _retention_last = time.monotonic()
    events, events_more = 0, False
    if RAW_EVENT_KEEP is not None:
        events, events_more = _drain(
            _db_batch(raw_events.delete_old, older_than=RAW_EVENT_KEEP, limit=RETENTION_BATCH),
            RETENTION_BATCH, RETENTION_TABLE_BUDGET_S)
    texts, texts_more = 0, False
    if MESSAGE_TEXT_KEEP is not None:
        texts, texts_more = _drain(
            _db_batch(messages.anonymize_old, older_than=MESSAGE_TEXT_KEEP, limit=RETENTION_BATCH),
            RETENTION_BATCH, RETENTION_TABLE_BUDGET_S)
    with connect() as conn:
        sessions = staff_sessions.delete_expired(conn, older_than=STAFF_SESSION_KEEP)
    with connect() as conn:  # wrong-password tries past LOGIN_WINDOW_MINUTES (0019): staff data, minutes only
        tries = login_attempts.delete_old(conn, older_than=login_window())
    _retention_backlog = events_more or texts_more
    if events or texts or sessions or tries:
        log.info("retention: %d event(s) deleted, %d message text(s) emptied, %d session(s), %d login try(s) deleted%s",
                 events, texts, sessions, tries, " (backlog left: next pass on the next sweep)" if _retention_backlog else "")


def check_ticket_no_capacity() -> None:
    """WARNING when the newest ticket id passed TICKET_NO_WARN_AT (one indexed max(id) read)."""
    with connect() as conn:
        newest = conn.execute("SELECT max(id) AS id FROM tickets").fetchone()["id"]
    if newest is not None and newest >= TICKET_NO_WARN_AT:
        log.warning("ticket_no: %d of %d numbers used, %d left; widen the format (new migration) before ZZ99999",
                    newest, TICKET_NO_LAST, max(0, TICKET_NO_LAST - newest))


def ticket_no_capacity() -> None:
    """check_ticket_no_capacity at most every TICKET_NO_EVERY_S."""
    global _ticket_no_last
    if _ticket_no_last and time.monotonic() - _ticket_no_last < TICKET_NO_EVERY_S:
        return
    _ticket_no_last = time.monotonic()
    check_ticket_no_capacity()


def sweep(guard: SendGuard) -> None:
    _step("sessions", close_sessions)
    _step("overdue", overdue)
    _step("waiting_notices", waiting_notices, guard)
    _step("timeouts", timeouts, guard)
    _step("outbox", flush_outbox, guard)
    _step("data_retention", data_retention)
    _step("ticket_no_capacity", ticket_no_capacity)
