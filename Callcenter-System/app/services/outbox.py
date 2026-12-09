"""Deliver stored outbound messages through sendGuard and record the result (STRUCTURE_UX §9.1 #8).

Every bot/staff message is a `messages` row first (send_status NULL), claimed by one sender,
sent here, then settled: sent / failed / dropped. A retryable LINE error leaves the row unsent
for the outbox sweep (app/services/ticket_sweeper.py), which pushes it with the same
X-Line-Retry-Key, so LINE delivers it at most once.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime

from app.db import connect
from app.line.client import LineApiError
from app.repositories import messages, tickets
from app.repositories.messages import Outbound
from app.repositories.staff_events import notify_staff
from app.services.send_guard import SendGuard

log = logging.getLogger("line_chat.outbox")


@dataclass
class Delivery:
    sent: int = 0
    failed: int = 0
    dropped: int = 0
    retry: int = 0  # left unsent for the sweeper

    def __str__(self) -> str:
        return f"sent={self.sent} failed={self.failed} dropped={self.dropped} retry={self.retry}"


def retry_key(message_id: int) -> str:
    """One key per stored message, shared by every sender (staff API, worker, sweeper)."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"line_chat_v2:message:{message_id}"))


def settle(message_id: int, status: str, error: str | None = None) -> None:
    """Record the result in its own short transaction; tell the web when the chat is a ticket's."""
    with connect() as conn:
        settled = messages.mark_result(conn, message_id, status, error)  # type: ignore[arg-type]
        if settled is None:
            return  # another sender settled it first
        ticket_id = None
        if status == "failed":
            ticket_id = tickets.record_send_failed(conn, message_id)
        elif status == "sent":
            ticket_id = tickets.ticket_of_conversation(conn, settled["conversation_id"])
        if ticket_id is not None:
            notify_staff(conn, "ticket_message", ticket_id=ticket_id, message_id=message_id)


def deliver(
    guard: SendGuard,
    rows: list[Outbound],
    *,
    reply_token: str | None = None,
    reply_token_expires_at: datetime | None = None,
) -> Delivery:
    """Send rows in order, one LINE call each. The reply token (if any) serves the first call
    that reaches LINE; the rest are pushes."""
    result = Delivery()
    for row in rows:
        try:
            sent = guard.send(
                store_id=row.store_id,
                to=row.line_user_id,
                messages=row.line_payload,
                reply_token=reply_token,
                reply_token_expires_at=reply_token_expires_at,
                retry_key=retry_key(row.id),
                ai_conversation_id=row.conversation_id if row.ai_answer else None,
            )
        except LineApiError as exc:
            reply_token = None  # LINE saw the token (or failed with it); never reuse it
            if exc.retryable:
                with connect() as conn:
                    messages.release(conn, row.id)
                result.retry += 1
                log.warning("message=%s send failed (LINE %s), will retry", row.id, exc.status or "network")
            else:
                settle(row.id, "failed", f"LINE {exc.status}")
                result.failed += 1
                log.warning("message=%s send failed (LINE %s)", row.id, exc.status)
            continue
        if sent.sent:
            reply_token = None
            settle(row.id, "sent")
            result.sent += 1
        else:
            # A staff reply that cannot go out is a failure the staff member must see;
            # a bot message the guard refused never reached the customer and is hidden.
            status = "failed" if row.sender_type == "staff" else "dropped"
            settle(row.id, status, f"dropped: {sent.drop_reason}")
            if status == "failed":
                result.failed += 1
            else:
                result.dropped += 1
            log.info("message=%s dropped (%s)", row.id, sent.drop_reason)
    return result
