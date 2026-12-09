"""login_attempts (migration 0019): the wrong-password counter every Core API machine shares.

Rows hold sha256 of the account key and a time, nothing else (no name, password or IP). One
short transaction per call; `reserve` takes a per-account advisory lock (two-number form, its
own LOCK_CLASS) so tries at once for one account are counted one after the other.
"""

from __future__ import annotations

from datetime import timedelta
from hashlib import sha256

import psycopg

LOCK_CLASS = 1280265543  # 'LOGG' as 4 bytes; never the AI slots' class (app/ai/slots.py)


def account_hash(key: str) -> bytes:
    return sha256(key.encode("utf-8")).digest()


def reserve(conn: psycopg.Connection, account: bytes, *, max_failures: int, window: timedelta) -> tuple[int | None, float]:
    """Count one more try for `account` unless it already has `max_failures` inside `window`.
    Returns (row id, 0) when the try may go to AD, else (None, seconds until the oldest leaves)."""
    conn.execute("SELECT pg_advisory_xact_lock(%s, hashtext(%s))", (LOCK_CLASS, account.hex()))
    conn.execute("DELETE FROM login_attempts WHERE account_hash = %s AND at <= now() - %s", (account, window))
    row = conn.execute(
        """SELECT count(*) AS n, extract(epoch FROM now() - min(at)) AS age
           FROM login_attempts WHERE account_hash = %s""",
        (account,),
    ).fetchone()
    if row["n"] >= max_failures:
        return None, max(0.0, window.total_seconds() - float(row["age"]))
    new = conn.execute("INSERT INTO login_attempts (account_hash) VALUES (%s) RETURNING id", (account,)).fetchone()
    return new["id"], 0.0


def cancel(conn: psycopg.Connection, attempt_id: int) -> None:
    """The try did not count (AD did not answer, account already locked, password must change)."""
    conn.execute("DELETE FROM login_attempts WHERE id = %s", (attempt_id,))


def reset(conn: psycopg.Connection, account: bytes) -> int:
    """A good password: the account starts again from zero on every machine."""
    return conn.execute("DELETE FROM login_attempts WHERE account_hash = %s", (account,)).rowcount


def delete_old(conn: psycopg.Connection, *, older_than: timedelta) -> int:
    """Retention (sweeper): rows that left the window no longer count for anything."""
    return conn.execute("DELETE FROM login_attempts WHERE at <= now() - %s", (older_than,)).rowcount
