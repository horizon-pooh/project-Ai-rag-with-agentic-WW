"""Admin service dashboard (DESIGN §8 "สูตร Dashboard งานบริการ", approved 2026-11-13).

Builds the whole answer of GET /api/admin/dashboard/service in one connection: the live numbers,
the period numbers, the close options and the weekday × hour grid. The formulas are in the SQL of
app/repositories/dashboard.py; this module only picks the period and the business hours.

Periods are Thai calendar days ending now: `today` from 00:00, `7d` = today and the 6 days before,
`30d` = today and the 29 days before. 30 days is the longest on purpose (longer needs a daily
summary table at production volume).
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

import psycopg

from app.core import business_hours
from app.core.business_hours import THAI_TZ
from app.repositories import dashboard as repo
from app.repositories.dashboard import OpenHours

log = logging.getLogger("line_chat.dashboard")

Period = Literal["today", "7d", "30d"]
_PERIOD_DAYS: dict[str, int] = {"today": 1, "7d": 7, "30d": 30}


def period_bounds(period: Period, now: datetime) -> tuple[datetime, datetime]:
    """[since, until) in UTC: since = 00:00 Thai time, (days - 1) days before today."""
    local_midnight = now.astimezone(THAI_TZ).replace(hour=0, minute=0, second=0, microsecond=0)
    since = local_midnight - timedelta(days=_PERIOD_DAYS[period] - 1)
    return since.astimezone(timezone.utc), now.astimezone(timezone.utc)


def open_hours(rows: list[dict[str, Any]]) -> OpenHours:
    """Parse each store's business_hours the way the customer flow does (a bad value = always open)."""
    out = OpenHours()
    for row in rows:
        try:
            hours = business_hours.parse(row["business_hours"])
        except business_hours.BadBusinessHours as exc:
            log.warning("store=%s business_hours ignored (%s): treated as always open", row["store"], exc)
            hours = None
        if hours is None:
            out.always_open.append(row["store"])
            continue
        for i, span in enumerate(hours.days):
            if span is None:
                continue
            out.store_ids.append(row["store"])
            out.isodows.append(i + 1)  # Hours.days is Monday first
            out.opens.append(span[0])
            out.closes.append(span[1])
    return out


def _duration(row: dict[str, Any], name: str) -> dict[str, Any]:
    p50, p90 = row[f"{name}_p50"], row[f"{name}_p90"]
    return {
        "p50_s": round(p50) if p50 is not None else None,
        "p90_s": round(p90) if p90 is not None else None,
        "n": row[f"{name}_n"],
    }


def service_dashboard(
    conn: psycopg.Connection, *, store_id: str | None, period: Period, now: datetime | None = None
) -> dict[str, Any] | None:
    """None = `store_id` is not a store."""
    now = now or datetime.now(timezone.utc)
    since, until = period_bounds(period, now)
    store_rows = repo.store_hours(conn, store_id)
    if store_id is not None and not store_rows:
        return None
    hours = open_hours(store_rows)

    live = repo.live_counts(conn, store_id)
    t = repo.period_totals(conn, store_id, since, until, hours)
    dispositions = repo.period_dispositions(conn, store_id, since, until, hours)

    grid = [[0] * 24 for _ in range(7)]  # [Monday … Sunday][00 … 23] Thai time
    for cell in repo.period_heatmap(conn, store_id, since, until, hours):
        grid[cell["isodow"] - 1][cell["hour"]] = cell["count"]

    return {
        "period": period,
        "store_id": store_id,  # store.store, null = every store
        "since": since,
        "until": until,
        "live": {
            "waiting": live["waiting"],
            "oldest_wait_s": live["oldest_wait_s"],
            "overdue": live["overdue"],
            "assigned": live["assigned"],
        },
        "tickets": {
            "total": t["new_total"],
            "by_reason": {"menu": t["new_menu"], "keyword": t["new_keyword"], "ai_failure": t["new_ai_failure"]},
            "out_of_hours": t["out_of_hours"],
            "unreachable": t["unreachable"],
        },
        "wait": _duration(t, "wait"),
        "first_reply": _duration(t, "first_reply"),
        "handle": _duration(t, "handle"),
        "closed": {
            "total": t["closed_total"],
            "by_reason": {
                "staff_closed": t["closed_staff"],
                "user_resumed": t["closed_user_resumed"],
                "timeout": t["closed_timeout"],
            },
            "unclaimed": {
                "total": t["unclaimed_total"],
                "user_resumed": t["unclaimed_user_resumed"],
                "timeout": t["unclaimed_timeout"],
            },
            "dispositions": [{"key": d["key"], "label": d["label"], "count": d["count"]} for d in dispositions],
        },
        "by_hour": grid,
    }
