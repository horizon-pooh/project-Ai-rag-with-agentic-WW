"""line_raw_events: every webhook event, stored before we answer 200 (STRUCTURE_UX §9.1 #2).

The row is also the worker's job (migration 0014, app/repositories/event_queue.py): stored with
process_status NULL (waiting) and the reply token, which is cleared when the job ends.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

NOTIFY_CHANNEL = "line_events"  # payload = store code only, never customer data

# LINE accepts a reply token for about one minute; keep a margin.
REPLY_TOKEN_TTL = timedelta(seconds=50)


def _occurred_at(event: dict[str, Any]) -> datetime:
    ms = event.get("timestamp")
    if isinstance(ms, (int, float)):
        return datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return datetime.now(timezone.utc)


def insert_events(conn: psycopg.Connection, store_id: str, events: list[dict[str, Any]]) -> list[int]:
    """Insert new events, skip ones already stored (LINE redelivery). Returns ids of new rows."""
    return [row_id for row_id, _ in insert_new_events(conn, store_id, events)]


def insert_new_events(
    conn: psycopg.Connection, store_id: str, events: list[dict[str, Any]]
) -> list[tuple[int, dict[str, Any]]]:
    """Like insert_events, but returns (row id, event) of the new rows only, so the webhook can
    run control commands once per event even when LINE redelivers the batch.

    The reply token is taken out of the payload (the table CHECK forbids it there) and kept in
    its own column, cleared when the job ends: used once.
    """
    received = datetime.now(timezone.utc)
    new: list[tuple[int, dict[str, Any]]] = []
    for event in events:
        event_id = event.get("webhookEventId")
        if not isinstance(event_id, str) or not event_id:
            continue  # not a real LINE event; nothing to dedupe on
        payload = {k: v for k, v in event.items() if k != "replyToken"}
        reply_token = event.get("replyToken") if isinstance(event.get("replyToken"), str) else None
        source = event.get("source") if isinstance(event.get("source"), dict) else {}
        row = conn.execute(
            """
            INSERT INTO line_raw_events
                (store_id, webhook_event_id, line_user_id, event_type, payload, occurred_at, received_at,
                 reply_token, reply_token_expires_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (webhook_event_id) DO NOTHING
            RETURNING id
            """,
            (
                store_id,
                event_id,
                source.get("userId"),
                str(event.get("type") or "unknown"),
                Jsonb(payload),
                _occurred_at(event),
                received,
                reply_token,
                received + REPLY_TOKEN_TTL if reply_token else None,
            ),
        ).fetchone()
        if row:
            new.append((row["id"], event))
    if new:
        # Delivered on commit: the worker wakes up only once the rows are visible.
        conn.execute("SELECT pg_notify(%s, %s)", (NOTIFY_CHANNEL, store_id))
    return new


def delete_old(conn: psycopg.Connection, *, older_than: timedelta, limit: int) -> int:
    """Retention (off: customer data is kept, ticket_sweeper.RAW_EVENT_KEEP): remove finished
    events older than `older_than`, one small batch per call. The row is deleted, not emptied;
    ticket_message.raw_event_id of the messages it produced becomes NULL (ON DELETE SET NULL).
    Events still waiting or being processed stay."""
    return conn.execute(
        """
        DELETE FROM line_raw_events
        WHERE id IN (
            SELECT id FROM line_raw_events
            WHERE received_at < now() - %s AND process_status IS NOT NULL AND process_status <> 'processing'
            ORDER BY received_at
            LIMIT %s
            FOR UPDATE SKIP LOCKED)
        """,
        (older_than, limit),
    ).rowcount
