"""conversations: one AI session / handoff cycle per customer (DESIGN §3).

A customer has at most one live conversation (closed_at IS NULL). It ends when:
    - it is `bot` and the customer was silent longer than SESSION_TTL (DESIGN §1 "กฎ 3 ชม.");
      `waiting` / `human` never expire this way (the ticket sweeper handles those)
    - its ticket closes (DESIGN §3 "ล้างความจำแชท": the next message starts a new conversation,
      so the AI never reads the old chat)

Status changes (bot / waiting / human) are made only by app/repositories/tickets.apply_state,
which applies a Decision from app/core/handoff.py (STRUCTURE_UX §7 "เส้นแบ่งที่ห้ามข้าม").
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

import psycopg

SESSION_TTL = timedelta(hours=3)


@dataclass(frozen=True)
class Conversation:
    id: int
    store_id: str
    customer_id: int  # line_customer.id
    status: str


def lock_customer(conn: psycopg.Connection, customer_id: int) -> None:
    """Serialise the webhook and the worker for one customer for the rest of the transaction.

    Both may open a conversation for the same person at the same moment (a control command
    while a job is running); the partial UNIQUE index would refuse the second one anyway,
    the lock just keeps that from becoming an error.
    """
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"line_customer:{customer_id}",))


def lock_live(conn: psycopg.Connection, customer_id: int) -> Conversation | None:
    """The live conversation, locked FOR UPDATE (conversation first, then ticket: one lock order)."""
    row = conn.execute(
        """
        SELECT id, store_id, customer_id, status FROM conversations
        WHERE customer_id = %s AND closed_at IS NULL
        FOR UPDATE
        """,
        (customer_id,),
    ).fetchone()
    return Conversation(**row) if row else None


def open_live(
    conn: psycopg.Connection, store_id: str, customer_id: int, *, ttl: timedelta = SESSION_TTL
) -> Conversation:
    """The live conversation for this customer, locked; a stale `bot` one is closed and replaced.

    Call lock_customer first.
    """
    current = lock_live(conn, customer_id)
    if current is not None:
        expired = conn.execute(
            """
            UPDATE conversations SET closed_at = now(), close_reason = 'session_expired'
            WHERE id = %s AND status = 'bot' AND closed_at IS NULL
              AND COALESCE(last_user_message_at, opened_at) < now() - %s
            RETURNING id
            """,
            (current.id, ttl),
        ).fetchone()
        if expired is None:
            return current
    conn.execute(
        """
        INSERT INTO conversations (store_id, customer_id) VALUES (%s, %s)
        ON CONFLICT (customer_id) WHERE closed_at IS NULL DO NOTHING
        """,
        (store_id, customer_id),
    )
    created = lock_live(conn, customer_id)
    if created is None:  # cannot happen under lock_customer; fail loudly rather than guess
        raise RuntimeError("live conversation vanished")
    return created


def lock_by_id(conn: psycopg.Connection, conversation_id: int) -> Conversation | None:
    row = conn.execute(
        "SELECT id, store_id, customer_id, status FROM conversations WHERE id = %s FOR UPDATE",
        (conversation_id,),
    ).fetchone()
    return Conversation(**row) if row else None


def touch_customer_message(conn: psycopg.Connection, conversation_id: int) -> None:
    """The 3-hour session clock restarts with every customer message."""
    conn.execute("UPDATE conversations SET last_user_message_at = now() WHERE id = %s", (conversation_id,))


def status_of(conn: psycopg.Connection, conversation_id: int) -> str | None:
    """Current status for sendGuard; 'closed' once the conversation ended, None if it is gone."""
    row = conn.execute(
        "SELECT status, closed_at FROM conversations WHERE id = %s", (conversation_id,)
    ).fetchone()
    if row is None:
        return None
    return "closed" if row["closed_at"] is not None else row["status"]


def close_stale_sessions(conn: psycopg.Connection, *, ttl: timedelta = SESSION_TTL, limit: int = 500) -> int:
    """Sweeper: end `bot` conversations whose customer was silent longer than `ttl`.

    open_live does the same check lazily, so a late sweep never lets an old session through.
    """
    cur = conn.execute(
        """
        UPDATE conversations SET closed_at = now(), close_reason = 'session_expired'
        WHERE id IN (
            SELECT id FROM conversations
            WHERE closed_at IS NULL AND status = 'bot'
              AND COALESCE(last_user_message_at, opened_at) < now() - %s
            ORDER BY id
            LIMIT %s
            FOR UPDATE SKIP LOCKED)
        """,
        (ttl, limit),
    )
    return cur.rowcount
