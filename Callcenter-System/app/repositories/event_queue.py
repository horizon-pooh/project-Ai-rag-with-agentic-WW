"""The worker queue over line_raw_events (DESIGN §3 "ล็อกต่อลูกค้า", migration 0014).

Since 0014 there is no separate job table (event_jobs was dropped): a stored event is its own job.

    process_status NULL           waiting
    process_status 'processing'   a worker holds it; claimed_at = its lease
    anything else                 the result (done | failed | skipped | coalesced), written once
                                  with processed_at; the reply token is cleared at the same time

Order = smallest id first (ids are given in arrival order). `attempts` counts the claims and
`error` keeps the last error while the event is retried, then the final one.

One customer = (store_id, line_user_id). Rules:
    - claim in a short transaction: row lock (SKIP LOCKED) + an advisory lock per customer,
      so two workers never take two events of the same customer at once
    - while a job runs (the AI can take minutes) no lock and no transaction is held; the rows'
      'processing' + claimed_at is the customer's lease
    - finish / fail in a short transaction: the result is written to the rows
    - an expired lease goes back to waiting (or ends as 'failed' after max attempts)
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import psycopg

COALESCE_LIMIT = 10  # most rows answered in one job
ERROR_MAX = 500  # line_raw_events.error (CHECK in 0008)


@dataclass(frozen=True)
class Job:
    ids: tuple[int, ...]  # line_raw_events ids; first = the row that gets 'done', the rest 'coalesced'
    store_id: str
    line_user_id: str | None
    event_type: str
    payloads: tuple[dict[str, Any], ...]
    reply_token: str | None  # newest unused token of the claimed rows
    reply_token_expires_at: datetime | None
    attempts: int


def _is_text(row: dict[str, Any]) -> bool:
    message = row["payload"].get("message") if isinstance(row["payload"], dict) else None
    return row["event_type"] == "message" and isinstance(message, dict) and message.get("type") == "text"


def _short(error: str | None) -> str | None:
    return error[:ERROR_MAX] if error else None


def claim_next(conn: psycopg.Connection, lease: timedelta) -> Job | None:
    """Claim the oldest waiting work of one customer who has no job running. Commit right after."""
    head = conn.execute(
        """
        SELECT e.store_id, e.line_user_id
        FROM line_raw_events e
        WHERE e.process_status IS NULL
          AND NOT EXISTS (
              SELECT 1 FROM line_raw_events p
              WHERE p.process_status = 'processing'
                AND p.claimed_at > now() - %(lease)s
                AND p.store_id = e.store_id
                AND p.line_user_id IS NOT DISTINCT FROM e.line_user_id)
        ORDER BY e.id
        LIMIT 1
        FOR UPDATE OF e SKIP LOCKED
        """,
        {"lease": lease},
    ).fetchone()
    if head is None:
        return None

    store_id, user = head["store_id"], head["line_user_id"]
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"{store_id}:{user}",))
    # Re-check under the customer lock: another worker may have claimed this customer
    # between our first read and the lock (READ COMMITTED sees its commit now).
    busy = conn.execute(
        """
        SELECT 1 FROM line_raw_events
        WHERE process_status = 'processing' AND claimed_at > now() - %s
          AND store_id = %s AND line_user_id IS NOT DISTINCT FROM %s
        LIMIT 1
        """,
        (lease, store_id, user),
    ).fetchone()
    if busy:
        return None

    rows = conn.execute(
        """
        SELECT id, event_type, payload, reply_token, reply_token_expires_at, attempts
        FROM line_raw_events
        WHERE process_status IS NULL AND store_id = %s AND line_user_id IS NOT DISTINCT FROM %s
        ORDER BY id
        LIMIT %s
        FOR UPDATE SKIP LOCKED
        """,
        (store_id, user, COALESCE_LIMIT),
    ).fetchall()
    if not rows:
        return None

    # Coalesce a run of text messages; any other event is a job of its own.
    taken = [rows[0]]
    if _is_text(rows[0]) and user is not None:
        for row in rows[1:]:
            if not _is_text(row):
                break
            taken.append(row)

    ids = [r["id"] for r in taken]
    conn.execute(
        """
        UPDATE line_raw_events
        SET process_status = 'processing', claimed_at = now(), attempts = attempts + 1
        WHERE id = ANY(%s)
        """,
        (ids,),
    )
    with_token = [r for r in taken if r["reply_token"]]
    newest = with_token[-1] if with_token else None
    return Job(
        ids=tuple(ids),
        store_id=store_id,
        line_user_id=user,
        event_type=taken[0]["event_type"],
        payloads=tuple(r["payload"] for r in taken),
        reply_token=newest["reply_token"] if newest else None,
        reply_token_expires_at=newest["reply_token_expires_at"] if newest else None,
        attempts=max(r["attempts"] for r in taken) + 1,
    )


# The result columns of a finished row; the reply token is used once and gone with the job.
_DONE = """
    processed_at = now(), claimed_at = NULL, reply_token = NULL, reply_token_expires_at = NULL
"""


def finish(conn: psycopg.Connection, job: Job, status: str = "done", error: str | None = None) -> None:
    """Close the job: the first row gets `status` (done | skipped | failed), the others
    'coalesced'. Only rows this job still holds ('processing') are closed."""
    conn.execute(
        f"""
        UPDATE line_raw_events
        SET process_status = CASE WHEN id = %(first)s THEN %(status)s ELSE 'coalesced' END,
            error = %(error)s, {_DONE}
        WHERE id = ANY(%(ids)s) AND process_status = 'processing'
        """,
        {"first": job.ids[0], "status": status, "error": _short(error), "ids": list(job.ids)},
    )


def give_back(conn: psycopg.Connection, job: Job, error: str, max_attempts: int) -> str:
    """A retryable failure: waiting again, or ended as 'failed' once attempts reach the limit."""
    if job.attempts >= max_attempts:
        conn.execute(
            f"""
            UPDATE line_raw_events SET process_status = 'failed', error = %(error)s, {_DONE}
            WHERE id = ANY(%(ids)s) AND process_status = 'processing'
            """,
            {"ids": list(job.ids), "error": _short(error)},
        )
        return "failed"
    conn.execute(
        """
        UPDATE line_raw_events SET process_status = NULL, claimed_at = NULL, error = %s
        WHERE id = ANY(%s) AND process_status = 'processing'
        """,
        (_short(error), list(job.ids)),
    )
    return "pending"


def reclaim_expired(conn: psycopg.Connection, lease: timedelta, max_attempts: int) -> list[tuple[int, str]]:
    """Rows stuck in 'processing' past the lease (worker died): waiting again, or ended as failed."""
    failed = conn.execute(
        f"""
        UPDATE line_raw_events SET process_status = 'failed', error = 'lease expired', {_DONE}
        WHERE process_status = 'processing' AND claimed_at < now() - %(lease)s AND attempts >= %(max)s
        RETURNING id
        """,
        {"max": max_attempts, "lease": lease},
    ).fetchall()
    pending = conn.execute(
        """
        UPDATE line_raw_events SET process_status = NULL, claimed_at = NULL, error = 'lease expired'
        WHERE process_status = 'processing' AND claimed_at < now() - %(lease)s
        RETURNING id
        """,
        {"lease": lease},
    ).fetchall()
    return [(r["id"], "failed") for r in failed] + [(r["id"], "pending") for r in pending]
