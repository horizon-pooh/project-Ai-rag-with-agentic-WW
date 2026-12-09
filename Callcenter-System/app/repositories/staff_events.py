"""Live events for the Staff web: Postgres NOTIFY on channel `staff_events` (API_CONTRACT "Live events").

Producers (state core, worker, sweepers) call `notify_staff` inside the transaction that made
the change, so the event is delivered only on commit. The payload carries ids only, never
names, message text or LINE user ids (STRUCTURE_UX §9.1 #9); the web refetches what it needs.

Every event with a `ticket_id` also carries that ticket's `store_id` (looked up here, so no
producer can forget it): /api/events sends it only to sessions whose store scope covers it
(user = own store, admin = all; DESIGN §8, migrations 0011, 0014).
"""

from __future__ import annotations

import json
import logging

import psycopg

log = logging.getLogger("line_chat.staff_events")

CHANNEL = "staff_events"

EVENTS = frozenset({
    "ticket_new",
    "ticket_message",
    "ticket_claimed",
    "ticket_released",
    "ticket_closed",
    "ticket_closed_by_customer",
    "ticket_timeout",
    "customer_unreachable",
    "ticket_overdue",
    "customer_updated",  # the customer's LINE name was fetched or changed (ticket_id = their newest)
})


def notify_staff(conn: psycopg.Connection, event: str, **ids: int) -> None:
    """Queue one staff event, e.g. notify_staff(conn, "ticket_claimed", ticket_id=1, staff_id=3)."""
    if event not in EVENTS:
        raise ValueError(f"unknown staff event {event!r}")
    for key, value in ids.items():
        if not isinstance(value, int) or isinstance(value, bool):
            raise TypeError(f"staff event field {key} must be an id (int)")
    payload: dict[str, int | str] = dict(ids)
    if "ticket_id" in ids:
        row = conn.execute("SELECT store_id FROM tickets WHERE id = %s", (ids["ticket_id"],)).fetchone()
        if row is None:  # should not happen: only admins (all stores) will get this event
            log.warning("staff event %s: ticket %s not found, sent without store_id", event, ids["ticket_id"])
        else:
            payload["store_id"] = row["store_id"] if isinstance(row, dict) else row[0]
    conn.execute("SELECT pg_notify(%s, %s)", (CHANNEL, json.dumps({"event": event, **payload})))
