"""line_customer: one row per LINE user per store OA, the root of all customer data
(STRUCTURE_UX §9.1 #10; was `line_users` before migration 0014).

Name and mobile are stored only as sealed blobs (app/privacy/crypto.py) plus the masked mobile
and the search hash (DESIGN §5); this module never sees a plaintext mobile or name.
The name is the LINE displayName, refreshed by app/services/customer_profiles.py (0006).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Literal

import psycopg

ProfileStatus = Literal["ok", "not_found", "error"]


def upsert(conn: psycopg.Connection, store_id: str, line_user_id: str) -> int:
    """The customer's line_customer.id, creating the row on first contact."""
    row = conn.execute(
        """
        INSERT INTO line_customer (store_id, line_user_id) VALUES (%s, %s)
        ON CONFLICT (store_id, line_user_id) DO NOTHING
        RETURNING id
        """,
        (store_id, line_user_id),
    ).fetchone()
    if row is not None:
        return row["id"]
    row = conn.execute(
        "SELECT id FROM line_customer WHERE store_id = %s AND line_user_id = %s", (store_id, line_user_id)
    ).fetchone()
    return row["id"]


def find_id(conn: psycopg.Connection, store_id: str, line_user_id: str) -> int | None:
    """The customer's line_customer.id, or None when there is no row (nothing is created)."""
    row = conn.execute(
        "SELECT id FROM line_customer WHERE store_id = %s AND line_user_id = %s", (store_id, line_user_id)
    ).fetchone()
    return row["id"] if row else None


def set_reachable(conn: psycopg.Connection, customer_id: int, reachable: bool) -> None:
    """unfollow/block → unreachable_at = now(); follow again → NULL."""
    if reachable:
        conn.execute(
            "UPDATE line_customer SET unreachable_at = NULL, updated_at = now() WHERE id = %s AND unreachable_at IS NOT NULL",
            (customer_id,),
        )
    else:
        conn.execute(
            "UPDATE line_customer SET unreachable_at = now(), updated_at = now() WHERE id = %s AND unreachable_at IS NULL",
            (customer_id,),
        )


def store_mobile(
    conn: psycopg.Connection,
    customer_id: int,
    *,
    mobile_masked: str,
    mobile_enc: bytes,
    mobile_hash: bytes,
    key_version: int,
) -> None:
    """Latest mobile wins; the three columns and key_version are written together (DESIGN §5).

    The row carries one key_version for both blobs. The profile refresh
    (app/services/customer_profiles.py) re-seals the mobile when it writes a name with a newer key;
    here a name sealed with an older key is left as is: its blob still names its own key version
    (crypto.key_version_of), which is what a rotation re-seal looks at.
    """
    conn.execute(
        """
        UPDATE line_customer
        SET mobile_masked = %s, mobile_enc = %s, mobile_hash = %s, key_version = %s, updated_at = now()
        WHERE id = %s AND mobile_hash IS DISTINCT FROM %s
        """,
        (mobile_masked, mobile_enc, mobile_hash, key_version, customer_id, mobile_hash),
    )


# ---- LINE profile name (0006, app/services/customer_profiles.py) --------------------------------

@dataclass(frozen=True)
class ProfileTarget:
    """A customer whose profile is due; `checked_at` = the value seen, to spot a concurrent refresh."""
    customer_id: int
    store_id: str
    line_user_id: str = field(repr=False)
    checked_at: datetime | None


@dataclass(frozen=True)
class SealedRow:
    """The sealed columns of one row, locked FOR UPDATE."""
    store_id: str
    line_user_id: str = field(repr=False)
    name_enc: bytes | None = field(repr=False)
    mobile_enc: bytes | None = field(repr=False)
    key_version: int | None
    checked_at: datetime | None


def profile_due(
    conn: psycopg.Connection, customer_id: int, *, ok_every: timedelta, retry_every: timedelta
) -> ProfileTarget | None:
    """The customer if their profile is due: never checked, `ok` older than `ok_every`, or
    `not_found` / `error` older than `retry_every`. One indexed row read, no lock."""
    row = conn.execute(
        """
        SELECT id, store_id, line_user_id, profile_checked_at FROM line_customer
        WHERE id = %(id)s
          AND (profile_checked_at IS NULL
               OR (profile_status = 'ok' AND profile_checked_at < now() - %(ok)s)
               OR (profile_status <> 'ok' AND profile_checked_at < now() - %(retry)s))
        """,
        {"id": customer_id, "ok": ok_every, "retry": retry_every},
    ).fetchone()
    if row is None:
        return None
    return ProfileTarget(row["id"], row["store_id"], row["line_user_id"], row["profile_checked_at"])


def lock_sealed(conn: psycopg.Connection, customer_id: int) -> SealedRow | None:
    row = conn.execute(
        """
        SELECT store_id, line_user_id, name_enc, mobile_enc, key_version, profile_checked_at
        FROM line_customer WHERE id = %s FOR UPDATE
        """,
        (customer_id,),
    ).fetchone()
    if row is None:
        return None
    return SealedRow(
        store_id=row["store_id"],
        line_user_id=row["line_user_id"],
        name_enc=bytes(row["name_enc"]) if row["name_enc"] is not None else None,
        mobile_enc=bytes(row["mobile_enc"]) if row["mobile_enc"] is not None else None,
        key_version=row["key_version"],
        checked_at=row["profile_checked_at"],
    )


def store_profile_status(conn: psycopg.Connection, customer_id: int, status: ProfileStatus) -> None:
    """Record an attempt that leaves the sealed columns as they are."""
    conn.execute(
        "UPDATE line_customer SET profile_status = %s, profile_checked_at = now() WHERE id = %s",
        (status, customer_id),
    )


def store_profile_name(
    conn: psycopg.Connection,
    customer_id: int,
    *,
    name_enc: bytes | None,
    mobile_enc: bytes | None,
    key_version: int,
) -> None:
    """A successful attempt that writes the name. `mobile_enc` is the row's mobile, re-sealed by the
    caller when the row's key_version was older (one key_version for both blobs, DESIGN §5);
    mobile_masked / mobile_hash do not change."""
    conn.execute(
        """
        UPDATE line_customer
        SET name_enc = %s, mobile_enc = %s, key_version = %s,
            profile_status = 'ok', profile_checked_at = now(), updated_at = now()
        WHERE id = %s
        """,
        (name_enc, mobile_enc, key_version, customer_id),
    )


def profile_unchecked(conn: psycopg.Connection, *, limit: int) -> list[dict[str, object]]:
    """Customers whose profile was never asked for (scripts/backfill_profiles.py)."""
    return conn.execute(
        "SELECT id, store_id FROM line_customer WHERE profile_checked_at IS NULL ORDER BY id LIMIT %s",
        (limit,),
    ).fetchall()
