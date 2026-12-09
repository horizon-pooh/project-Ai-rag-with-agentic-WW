"""staff_sessions: one row per login, at most one shift long (DESIGN §8).

Only sha256 of the cookie token is stored (`token_hash`); the token itself never reaches the
database or a log. `last_seen_at` feeds the "is anyone online" check (STRUCTURE_UX §6.1 #1).
There is no shift switch (owner's decision 2026-11-05): logged in with the web open = online.
The old `on_duty` column was dropped in migration 0007.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta

import psycopg

from app.repositories.staff import StaffRecord, staff_from_row


@dataclass(frozen=True)
class SessionInfo:
    token_hash: bytes = field(repr=False)
    staff: StaffRecord
    expires_at: datetime
    # The person's store (staff_users.store_id, set from AD at login) if it is active; None for
    # an admin from head office, or when that store was switched off.
    store_id: str | None


def create_session(conn: psycopg.Connection, token_hash: bytes, staff_id: int, hours: int) -> datetime:
    """Insert a session (staff_sessions.user_id = staff_users.id); returns its expires_at."""
    row = conn.execute(
        """
        INSERT INTO staff_sessions (token_hash, user_id, expires_at)
        VALUES (%s, %s, now() + make_interval(hours => %s::int))
        RETURNING expires_at
        """,
        (token_hash, staff_id, hours),
    ).fetchone()
    return row["expires_at"]


def find_live(conn: psycopg.Connection, token_hash: bytes) -> SessionInfo | None:
    """The session if it is not revoked, not expired, and its person is not blocked and still has
    a role. Read on every request, so a role change or block applies at once (DESIGN §8)."""
    row = conn.execute(
        """
        SELECT s.expires_at, st.store AS store_id,
               u.id, u.ad_domain, u.ad_username, u.name, u.name_th, u.department, u.title,
               u.office, u.role, u.active, u.last_login_at
        FROM staff_sessions s
        JOIN staff_users u ON u.id = s.user_id
        LEFT JOIN store st ON st.store = u.store_id AND st.active
        WHERE s.token_hash = %s AND s.revoked_at IS NULL AND s.expires_at > now() AND u.active
          AND u.role IS NOT NULL
        """,
        (token_hash,),
    ).fetchone()
    if row is None:
        return None
    return SessionInfo(
        token_hash=token_hash,
        staff=staff_from_row(row),
        expires_at=row["expires_at"],
        store_id=row["store_id"],
    )


# Presence is allowed to lag (owner's decision 2026-11-05): last_seen_at is written at most once
# per TOUCH_EVERY_S per session, not on every SSE ping. "Online" = a live session
# whose last_seen_at is newer than ONLINE_WINDOW_S; the window covers a write that was skipped plus a
# missed heartbeat, so a person with the page open never drops out.
TOUCH_EVERY_S = 60
ONLINE_WINDOW_S = 180


def touch(conn: psycopg.Connection, token_hash: bytes) -> None:
    conn.execute(
        """
        UPDATE staff_sessions SET last_seen_at = now()
        WHERE token_hash = %s AND revoked_at IS NULL
          AND last_seen_at < now() - make_interval(secs => %s)
        """,
        (token_hash, TOUCH_EVERY_S),
    )


def revoke(conn: psycopg.Connection, token_hash: bytes) -> None:
    conn.execute(
        "UPDATE staff_sessions SET revoked_at = now() WHERE token_hash = %s AND revoked_at IS NULL",
        (token_hash,),
    )


def revoke_all(conn: psycopg.Connection, staff_id: int) -> int:
    """Revoke every live session of one person (blocking); returns how many."""
    cur = conn.execute(
        """
        UPDATE staff_sessions SET revoked_at = now()
        WHERE user_id = %s AND revoked_at IS NULL AND expires_at > now()
        """,
        (staff_id,),
    )
    return cur.rowcount


def online_count(conn: psycopg.Connection, store_id: str) -> int:
    """Staff who could pick up a ticket of this store right now (STRUCTURE_UX §6.1 #1-2).

    Online = live session (logged in, web open) with last_seen_at inside ONLINE_WINDOW_S. Counts the
    store's own users (staff_users.store_id) and admins, who see every store; dev never answers.
    """
    row = conn.execute(
        """
        SELECT count(DISTINCT s.user_id) AS n
        FROM staff_sessions s
        JOIN staff_users u ON u.id = s.user_id
        WHERE s.revoked_at IS NULL AND s.expires_at > now() AND u.active
          AND s.last_seen_at > now() - make_interval(secs => %s)
          AND (u.role = 'admin' OR (u.role = 'user' AND u.store_id = %s))
        """,
        (ONLINE_WINDOW_S, store_id),
    ).fetchone()
    return int(row["n"])


def delete_expired(conn: psycopg.Connection, *, older_than: timedelta) -> int:
    """Retention: sessions that ended (expired; a revoked one expires too) more than `older_than`
    ago. They no longer log anyone in; the row was only kept for a short look back."""
    return conn.execute(
        "DELETE FROM staff_sessions WHERE expires_at < now() - %s", (older_than,)
    ).rowcount
