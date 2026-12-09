"""Reads for the Admin service dashboard (DESIGN §8 "สูตร Dashboard งานบริการ", approved 2026-11-13).

Counts and durations only: no customer name, phone or message text is read, and no number is
per staff member (HR/DPO first). "First claim" = the first `claimed` row in ticket_events, not
tickets.assigned_at (that one moves when a released ticket is claimed again). Durations are
seconds; percentiles are `percentile_cont` (median and P90) with the n they were taken over.

Business hours are parsed in Python (app/core/business_hours.py, the same rules the customer
flow uses) and handed to SQL as rows, so a ticket's "opened inside business hours" is decided in
one place. Thai time for days and hours: 'Asia/Bangkok' (PostgreSQL's own time zone data).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, time
from typing import Any

import psycopg

THAI_ZONE = "Asia/Bangkok"


@dataclass(frozen=True)
class OpenHours:
    """Business hours of the stores in scope, ready for SQL. A store in `always_open` has no
    hours (NULL, or a malformed value: treated as always open, as in the customer flow); any other
    store is open only on the (isodow, open, close) rows listed for it."""
    always_open: list[str] = field(default_factory=list)
    store_ids: list[str] = field(default_factory=list)
    isodows: list[int] = field(default_factory=list)  # 1 = Monday … 7 = Sunday
    opens: list[time] = field(default_factory=list)
    closes: list[time] = field(default_factory=list)


def store_hours(conn: psycopg.Connection, store_id: str | None) -> list[dict[str, Any]]:
    """store + raw business_hours of every store in scope (inactive ones too: their old tickets count)."""
    return conn.execute(
        "SELECT store, business_hours FROM store WHERE %(s)s::text IS NULL OR store = %(s)s ORDER BY store",
        {"s": store_id},
    ).fetchall()


def live_counts(conn: psycopg.Connection, store_id: str | None) -> dict[str, Any]:
    """"ตอนนี้" 1–4: waiting, longest wait, waiting past the alert time, being handled."""
    return conn.execute(
        """
        SELECT count(*) FILTER (WHERE t.status = 'open') AS waiting,
               extract(epoch FROM now() - min(t.opened_at) FILTER (WHERE t.status = 'open'))::bigint
                   AS oldest_wait_s,
               count(*) FILTER (WHERE t.status = 'open'
                   AND t.opened_at < now() - make_interval(mins => s.unclaimed_alert_minutes)) AS overdue,
               count(*) FILTER (WHERE t.status = 'assigned') AS assigned
        FROM tickets t
        JOIN store s ON s.store = t.store_id
        WHERE t.status <> 'closed' AND (%(s)s::text IS NULL OR t.store_id = %(s)s)
        """,
        {"s": store_id},
    ).fetchone()


# One row per ticket opened in [since, until): its first claim, first staff reply, and whether it
# was opened inside its store's business hours. Every period query below reads from it.
_PERIOD_TICKETS = """
    WITH hours(store_id, isodow, open_t, close_t) AS (
        SELECT * FROM unnest(%(h_store)s::text[], %(h_dow)s::int[], %(h_open)s::time[], %(h_close)s::time[])
    ),
    pt AS (
        SELECT t.id, t.store_id, t.status, t.opened_at, t.closed_at, t.close_reason, t.close_disposition,
               t.handoff_reason, t.unreachable,
               (t.opened_at AT TIME ZONE %(zone)s) AS local_at,
               fc.at AS first_claim_at,
               fr.at AS first_reply_at
        FROM tickets t
        LEFT JOIN LATERAL (
            SELECT min(e.at) AS at FROM ticket_events e
            WHERE e.ticket_id = t.id AND e.type = 'claimed') fc ON true
        LEFT JOIN LATERAL (
            SELECT min(m.created_at) AS at FROM ticket_message m
            WHERE m.ticket_id = t.id AND m.sender_type = 'staff') fr ON true
        WHERE t.opened_at >= %(since)s AND t.opened_at < %(until)s
          AND (%(s)s::text IS NULL OR t.store_id = %(s)s)
    ),
    p AS (
        SELECT pt.*,
               (pt.store_id = ANY(%(always_open)s::text[]) OR EXISTS (
                   SELECT 1 FROM hours h
                   WHERE h.store_id = pt.store_id
                     AND h.isodow = extract(isodow FROM pt.local_at)
                     AND CASE WHEN h.open_t <= h.close_t
                              THEN pt.local_at::time >= h.open_t AND pt.local_at::time < h.close_t
                              ELSE pt.local_at::time >= h.open_t OR pt.local_at::time < h.close_t  -- past midnight
                         END)) AS in_hours
        FROM pt
    )
"""


def _params(store_id: str | None, since: datetime, until: datetime, hours: OpenHours) -> dict[str, Any]:
    return {
        "s": store_id,
        "since": since,
        "until": until,
        "zone": THAI_ZONE,
        "always_open": hours.always_open,
        "h_store": hours.store_ids,
        "h_dow": hours.isodows,
        "h_open": hours.opens,
        "h_close": hours.closes,
    }


def _pct(expr: str, where: str, name: str) -> str:
    """median, P90 and n of a duration in seconds over the rows matching `where`."""
    return f"""
        percentile_cont(0.5) WITHIN GROUP (ORDER BY {expr}) FILTER (WHERE {where}) AS {name}_p50,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY {expr}) FILTER (WHERE {where}) AS {name}_p90,
        count(*) FILTER (WHERE {where}) AS {name}_n"""


_WAIT = "extract(epoch FROM first_claim_at - opened_at)"
_FIRST_REPLY = "extract(epoch FROM first_reply_at - opened_at)"
_HANDLE = "extract(epoch FROM closed_at - first_claim_at)"


def period_totals(
    conn: psycopg.Connection, store_id: str | None, since: datetime, until: datetime, hours: OpenHours
) -> dict[str, Any]:
    """"ช่วง" 5–11 in one pass over the period's tickets."""
    sql = _PERIOD_TICKETS + f"""
    SELECT count(*) AS new_total,
           count(*) FILTER (WHERE handoff_reason = 'menu') AS new_menu,
           count(*) FILTER (WHERE handoff_reason = 'keyword') AS new_keyword,
           count(*) FILTER (WHERE handoff_reason = 'ai_failure') AS new_ai_failure,
           count(*) FILTER (WHERE NOT in_hours) AS out_of_hours,
           {_pct(_WAIT, "first_claim_at IS NOT NULL AND in_hours", "wait")},
           {_pct(_FIRST_REPLY, "first_reply_at IS NOT NULL AND in_hours", "first_reply")},
           {_pct(_HANDLE, "close_reason = 'staff_closed' AND first_claim_at IS NOT NULL", "handle")},
           count(*) FILTER (WHERE status = 'closed') AS closed_total,
           count(*) FILTER (WHERE status = 'closed' AND first_claim_at IS NULL) AS unclaimed_total,
           count(*) FILTER (WHERE status = 'closed' AND first_claim_at IS NULL
                            AND close_reason = 'user_resumed') AS unclaimed_user_resumed,
           count(*) FILTER (WHERE status = 'closed' AND first_claim_at IS NULL
                            AND close_reason = 'timeout') AS unclaimed_timeout,
           count(*) FILTER (WHERE close_reason = 'staff_closed') AS closed_staff,
           count(*) FILTER (WHERE close_reason = 'user_resumed') AS closed_user_resumed,
           count(*) FILTER (WHERE close_reason = 'timeout') AS closed_timeout,
           count(*) FILTER (WHERE unreachable) AS unreachable
    FROM p
    """
    return conn.execute(sql, _params(store_id, since, until, hours)).fetchone()


def period_dispositions(
    conn: psycopg.Connection, store_id: str | None, since: datetime, until: datetime, hours: OpenHours
) -> list[dict[str, Any]]:
    """"ช่วง" 10: staff-closed tickets by close option, most used first (label from close_dispositions)."""
    sql = _PERIOD_TICKETS + """
    SELECT p.close_disposition AS key, COALESCE(d.label, p.close_disposition) AS label, count(*) AS count
    FROM p
    LEFT JOIN close_dispositions d ON d.key = p.close_disposition
    WHERE p.close_reason = 'staff_closed'
    GROUP BY p.close_disposition, d.label, d.sort_order
    ORDER BY count(*) DESC, d.sort_order NULLS LAST, p.close_disposition
    """
    return conn.execute(sql, _params(store_id, since, until, hours)).fetchall()


def period_heatmap(
    conn: psycopg.Connection, store_id: str | None, since: datetime, until: datetime, hours: OpenHours
) -> list[dict[str, Any]]:
    """"ช่วง" 12: tickets opened per (Thai weekday, hour); only non-empty cells come back."""
    sql = _PERIOD_TICKETS + """
    SELECT extract(isodow FROM local_at)::int AS isodow, extract(hour FROM local_at)::int AS hour, count(*) AS count
    FROM p
    GROUP BY 1, 2
    """
    return conn.execute(sql, _params(store_id, since, until, hours)).fetchall()
