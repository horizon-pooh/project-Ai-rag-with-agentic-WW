"""ticket_message: every chat line, inbound and outbound (DESIGN §4, STRUCTURE_UX §9.1 #3, #8;
the table was `messages` before migration 0014).

`text` is the original (staff only); `text_redacted` is what the AI and logs may use.
`ticket_id` = the ticket the line belongs to (NULL = bot-only chat): the conversation's live
ticket when the line was stored, and also the line that opened or closed that ticket.

A message row is a fact: its text never changes, and an outbound row gets its result
(`send_status`, `sent_at`, `send_error`) once. The sending itself is a row in
outbound_deliveries (migration 0009): made together with the outbound message, before anything
is sent, with the LINE message objects to send; claimed with a short lease (`claimed_at`) by the
one sender that delivers it, so the worker, the staff API and the outbox sweeper never send the
same message twice at once; deleted when the message is settled.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any, Literal

import psycopg
from psycopg.types.json import Jsonb

SenderType = Literal["customer", "bot", "staff"]
SEND_LEASE = timedelta(minutes=2)  # a sender that holds a delivery longer than this is presumed dead
SEND_ERROR_MAX = 200  # ticket_message.send_error (CHECK in 0008)
LINE_MESSAGE_ID_MAX = 64  # ticket_message.line_message_id (CHECK in 0008)


@dataclass(frozen=True)
class Outbound:
    """A stored outbound message ready to send."""
    id: int
    store_id: str
    conversation_id: int
    sender_type: SenderType
    line_user_id: str = field(repr=False)
    line_payload: list[dict[str, Any]] = field(repr=False)
    ai_answer: bool


def insert_inbound(
    conn: psycopg.Connection,
    *,
    store_id: str,
    conversation_id: int,
    ticket_id: int | None,
    message_type: str,
    text: str | None,
    text_redacted: str | None,
    dedupe_key: str,
    raw_event_id: int | None,
    line_message_id: str | None = None,
    media: dict[str, Any] | None = None,
) -> int | None:
    """Store one customer message; None if this LINE event was stored before (redelivery, retry).

    `ticket_id` = the conversation's live ticket (None = none). `line_message_id` = LINE's id of
    the message (not personal data): the link to its content at LINE (migration 0016). `media` =
    app/services/media.media_fields of the LINE message (migration 0017), None for text.
    """
    if not isinstance(line_message_id, str) or not 1 <= len(line_message_id) <= LINE_MESSAGE_ID_MAX:
        line_message_id = None
    row = conn.execute(
        """
        INSERT INTO ticket_message
            (store_id, conversation_id, ticket_id, sender_type, message_type, text, text_redacted,
             dedupe_key, raw_event_id, line_message_id, media)
        VALUES (%s, %s, %s, 'customer', %s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (dedupe_key) DO NOTHING
        RETURNING id
        """,
        (store_id, conversation_id, ticket_id, message_type, text, text_redacted, dedupe_key, raw_event_id,
         line_message_id, Jsonb(media) if media is not None else None),
    ).fetchone()
    return row["id"] if row else None


def set_ticket(conn: psycopg.Connection, message_id: int, ticket_id: int) -> None:
    """The customer message that opened a ticket was stored just before the ticket existed."""
    conn.execute(
        "UPDATE ticket_message SET ticket_id = %s WHERE id = %s AND ticket_id IS NULL", (ticket_id, message_id)
    )


def insert_outbound(
    conn: psycopg.Connection,
    *,
    store_id: str,
    conversation_id: int,
    ticket_id: int | None,
    sender_type: Literal["bot", "staff"],
    text: str,
    text_redacted: str,
    line_payload: list[dict[str, Any]],
    dedupe_key: str,
    sender_staff_id: int | None = None,
    ai_answer: bool = False,
    claim: bool = False,
) -> int:
    """Store an outbound message and its delivery row before it is sent; returns the message id
    (the existing one on repeat, and then nothing new is queued).

    `claim` = the caller will deliver it right after commit, so the outbox sweeper leaves it
    alone for SEND_LEASE. Unclaimed deliveries wait for the worker job of that customer (which
    can still use the reply token) and then for the sweeper.
    """
    row = conn.execute(
        """
        INSERT INTO ticket_message
            (store_id, conversation_id, ticket_id, sender_type, sender_staff_id, message_type, text,
             text_redacted, ai_answer, dedupe_key)
        VALUES (%s, %s, %s, %s, %s, 'text', %s, %s, %s, %s)
        ON CONFLICT (dedupe_key) DO NOTHING
        RETURNING id
        """,
        (store_id, conversation_id, ticket_id, sender_type, sender_staff_id, text, text_redacted, ai_answer,
         dedupe_key),
    ).fetchone()
    if row is None:
        return conn.execute("SELECT id FROM ticket_message WHERE dedupe_key = %s", (dedupe_key,)).fetchone()["id"]
    conn.execute(
        """
        INSERT INTO outbound_deliveries (message_id, line_payload, claimed_at)
        VALUES (%s, %s, CASE WHEN %s THEN now() END)
        """,
        (row["id"], Jsonb(line_payload), claim),
    )
    return row["id"]


def exists(conn: psycopg.Connection, dedupe_key: str) -> bool:
    return conn.execute("SELECT 1 FROM ticket_message WHERE dedupe_key = %s", (dedupe_key,)).fetchone() is not None


def recent_for_ai(conn: psycopg.Connection, conversation_id: int, *, limit: int) -> list[dict[str, Any]]:
    """The last `limit` messages of one conversation, oldest first, redacted text only (the AI
    never gets `text`). Dropped/failed outbound rows never reached the customer and are left out,
    and so are the old "กำลังค้นหา" notices (dedupe key ai_wait:…, sent until 2026-11-27, now
    LINE's loading animation): they carry no content."""
    rows = conn.execute(
        """
        SELECT sender_type, message_type, text_redacted FROM ticket_message
        WHERE conversation_id = %s AND anonymized_at IS NULL
          AND (sender_type = 'customer' OR send_status IS NULL OR send_status = 'sent')
          AND dedupe_key NOT LIKE 'ai\\_wait:%%'
        ORDER BY id DESC
        LIMIT %s
        """,
        (conversation_id, limit),
    ).fetchall()
    return list(reversed(rows))


def _claim(conn: psycopg.Connection, where: str, params: dict[str, Any]) -> list[Outbound]:
    """Lease the deliveries matching `where` (aliases: d = outbound_deliveries, m = its message)
    to the caller. Where to send comes from the message's conversation and customer."""
    rows = conn.execute(
        f"""
        WITH picked AS (
            SELECT d.message_id FROM outbound_deliveries d
            JOIN ticket_message m ON m.id = d.message_id
            WHERE m.send_status IS NULL AND {where}
            ORDER BY d.message_id
            LIMIT %(limit)s
            FOR UPDATE OF d SKIP LOCKED),
        claimed AS (
            UPDATE outbound_deliveries d SET claimed_at = now(), attempts = d.attempts + 1
            FROM picked WHERE d.message_id = picked.message_id
            RETURNING d.message_id, d.line_payload)
        SELECT m.id, m.store_id, m.conversation_id, m.sender_type, u.line_user_id, claimed.line_payload,
               m.ai_answer
        FROM claimed
        JOIN ticket_message m ON m.id = claimed.message_id
        JOIN conversations c ON c.id = m.conversation_id
        JOIN line_customer u ON u.id = c.customer_id
        ORDER BY m.id
        """,
        params,
    ).fetchall()
    return [Outbound(**r) for r in rows]


def claim_for_customer(conn: psycopg.Connection, customer_id: int, *, limit: int = 10) -> list[Outbound]:
    """Unsent bot messages of one customer not held by another sender (the worker job delivers
    them with the reply token: control-command acks stored by the webhook, the echo answer)."""
    return _claim(
        conn,
        """m.conversation_id IN (SELECT id FROM conversations WHERE customer_id = %(customer)s)
           AND m.sender_type = 'bot'
           AND (d.claimed_at IS NULL OR d.claimed_at < now() - %(lease)s)""",
        {"customer": customer_id, "lease": SEND_LEASE, "limit": limit},
    )


def claim_by_ids(conn: psycopg.Connection, ids: list[int]) -> list[Outbound]:
    """Messages this caller stored with claim=True in an earlier transaction (refresh the lease)."""
    if not ids:
        return []
    return _claim(conn, "d.message_id = ANY(%(ids)s)", {"ids": ids, "limit": len(ids)})


def claim_stale(conn: psycopg.Connection, *, grace: timedelta, limit: int = 50) -> list[Outbound]:
    """Outbox sweep: deliveries nobody finished (worker job failed, process died after commit).

    Unclaimed ones get `grace` first so the customer's own job can use its reply token.
    """
    return _claim(
        conn,
        """((d.claimed_at IS NULL AND m.created_at < now() - %(grace)s)
            OR d.claimed_at < now() - %(lease)s)""",
        {"grace": grace, "lease": SEND_LEASE, "limit": limit},
    )


def expire_unsent(conn: psycopg.Connection, *, max_age: timedelta, max_attempts: int) -> list[int]:
    """Give up on deliveries that are too old or failed too often: a reply hours late confuses
    more than it helps. Their messages become `failed`; returns the message ids (send_failed
    events are written by the caller)."""
    rows = conn.execute(
        """
        WITH gone AS (
            DELETE FROM outbound_deliveries d
            USING ticket_message m
            WHERE m.id = d.message_id
              AND (d.claimed_at IS NULL OR d.claimed_at < now() - %(lease)s)
              AND (m.created_at < now() - %(max_age)s OR d.attempts >= %(max_attempts)s)
            RETURNING d.message_id)
        UPDATE ticket_message m SET send_status = 'failed', send_error = 'expired unsent'
        FROM gone
        WHERE m.id = gone.message_id AND m.send_status IS NULL
        RETURNING m.id
        """,
        {"lease": SEND_LEASE, "max_age": max_age, "max_attempts": max_attempts},
    ).fetchall()
    return [r["id"] for r in rows]


def release(conn: psycopg.Connection, message_id: int) -> None:
    """A retryable failure: keep the delivery and let the sweeper try again after a short wait."""
    conn.execute(
        "UPDATE outbound_deliveries SET claimed_at = now() - %s WHERE message_id = %s",
        (SEND_LEASE - timedelta(seconds=30), message_id),
    )


def mark_result(
    conn: psycopg.Connection, message_id: int, status: Literal["sent", "failed", "dropped"], error: str | None = None
) -> dict[str, Any] | None:
    """Record the send result and end the delivery. Returns {conversation_id, store_id,
    sender_type} or None if the message was already settled (another sender finished first).

    Delivery row first, then the message: the same lock order as expire_unsent.
    """
    conn.execute("DELETE FROM outbound_deliveries WHERE message_id = %s", (message_id,))
    return conn.execute(
        """
        UPDATE ticket_message
        SET send_status = %s, send_error = %s, sent_at = CASE WHEN %s = 'sent' THEN now() END
        WHERE id = %s AND send_status IS NULL
        RETURNING conversation_id, store_id, sender_type
        """,
        (status, error[:SEND_ERROR_MAX] if error else None, status, message_id),
    ).fetchone()


def conversation_of(conn: psycopg.Connection, message_id: int) -> dict[str, Any] | None:
    return conn.execute(
        "SELECT conversation_id, store_id FROM ticket_message WHERE id = %s", (message_id,)
    ).fetchone()


# ---- media kept as a link (migrations 0016, 0017, app/services/media.py) ---------------------

def media_source(conn: psycopg.Connection, message_id: int, *, store_id: str | None) -> dict[str, Any] | None:
    """A customer message with its link and `media` fields; None when it does not exist, is not
    from a customer, or is outside `store_id` (None = every store, admin)."""
    return conn.execute(
        """
        SELECT m.id, m.store_id, m.message_type, m.line_message_id, m.media
        FROM ticket_message m
        WHERE m.id = %(id)s AND m.sender_type = 'customer'
          AND (%(store)s::text IS NULL OR m.store_id = %(store)s)
        """,
        {"id": message_id, "store": store_id},
    ).fetchone()


# ---- retention (app/services/ticket_sweeper.py) ------------------------------------------------

def anonymize_old(conn: psycopg.Connection, *, older_than: timedelta, limit: int) -> int:
    """Empty both text columns of messages older than `older_than` (STRUCTURE_UX §9.2: 12 months);
    the row stays, so tickets keep their timeline and counts. One small batch per call."""
    return conn.execute(
        """
        UPDATE ticket_message SET text = NULL, text_redacted = NULL, anonymized_at = now()
        WHERE id IN (
            SELECT id FROM ticket_message
            WHERE anonymized_at IS NULL AND created_at < now() - %s
            ORDER BY created_at
            LIMIT %s
            FOR UPDATE SKIP LOCKED)
        """,
        (older_than, limit),
    ).rowcount
