"""store: one row per branch and its LINE OA (migration 0014, was `branches`).

The key `store.store` is the store code, e.g. "S017" (head office "H090"); every other table
points at it with `store_id` (text). `ad_org_code` is the store's code as AD writes it in
extensionAttribute3 (without the LDAP_ORG_PREFIX company prefix), matched with
staff_users.org_code at login.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import psycopg


@dataclass(frozen=True)
class Store:
    store: str
    slug: str
    store_name: str
    line_channel_ref: str


# Store code -> slug of the stores this process loaded at start-up, for log lines only
# (`slug_of`). Both app.main and app.worker load them once through active_stores.
_SLUGS: dict[str, str] = {}


def active_stores(conn: psycopg.Connection) -> list[Store]:
    rows = conn.execute(
        "SELECT store, slug, store_name, line_channel_ref FROM store WHERE active ORDER BY store"
    ).fetchall()
    stores = [Store(**row) for row in rows]
    _SLUGS.update({s.store: s.slug for s in stores})
    return stores


def slug_of(store_id: str | None) -> str:
    """The store slug for a log line ("test2"); the code when this process did not load it."""
    if store_id is None:
        return "-"
    return _SLUGS.get(store_id, store_id)


@dataclass(frozen=True)
class StoreSettings:
    """Per-store values the customer flow and the sweeper need (DESIGN §3, STRUCTURE_UX §6.1)."""
    store: str
    phone: str | None
    business_hours: Any  # raw jsonb; parsed by app/core/business_hours.py
    unclaimed_alert_minutes: int
    ticket_timeout_minutes: int


def get_settings(conn: psycopg.Connection, store_id: str) -> StoreSettings | None:
    row = conn.execute(
        """
        SELECT store, phone, business_hours, unclaimed_alert_minutes, ticket_timeout_minutes
        FROM store WHERE store = %s
        """,
        (store_id,),
    ).fetchone()
    return StoreSettings(**row) if row else None
