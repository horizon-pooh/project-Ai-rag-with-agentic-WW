"""close_dispositions: the close-case options (migration 0005, API_CONTRACT "Disposition").

`key` is what tickets.close_disposition stores and never changes. Admin writes call
`lock_all` first: every row FOR UPDATE in key order, so two admins (or an admin and a staff
close that holds one row FOR SHARE) serialise instead of interleaving.
"""

from __future__ import annotations

from typing import Any

import psycopg

_COLUMNS = "d.key, d.label, d.needs_note, d.active, d.sort_order"
_ORDER = "ORDER BY d.sort_order, d.key"


def _body(row: dict[str, Any], *, with_usage: bool = False) -> dict[str, Any]:
    out = {
        "key": row["key"],
        "label": row["label"],
        "needs_note": row["needs_note"],
        "active": row["active"],
        "sort_order": row["sort_order"],
    }
    if with_usage:
        out["used_count"] = row["used_count"]
    return out


def list_all(conn: psycopg.Connection, *, with_usage: bool = False) -> list[dict[str, Any]]:
    """Every option, inactive ones included, in dialog order."""
    if with_usage:
        rows = conn.execute(
            f"""
            SELECT {_COLUMNS}, COALESCE(u.n, 0) AS used_count
            FROM close_dispositions d
            LEFT JOIN (SELECT close_disposition, count(*) AS n FROM tickets
                       WHERE close_disposition IS NOT NULL GROUP BY close_disposition) u
                   ON u.close_disposition = d.key
            {_ORDER}
            """
        ).fetchall()
    else:
        rows = conn.execute(f"SELECT {_COLUMNS} FROM close_dispositions d {_ORDER}").fetchall()
    return [_body(r, with_usage=with_usage) for r in rows]


def get_for_close(conn: psycopg.Connection, key: str) -> dict[str, Any] | None:
    """The option a ticket is being closed with, held FOR SHARE until the close commits, so an
    admin cannot hide or delete it in between."""
    row = conn.execute(f"SELECT {_COLUMNS} FROM close_dispositions d WHERE d.key = %s FOR SHARE", (key,)).fetchone()
    return _body(row) if row else None


def lock_all(conn: psycopg.Connection) -> list[dict[str, Any]]:
    """Every option FOR UPDATE (key order: one lock order everywhere), returned in dialog order."""
    rows = conn.execute(f"SELECT {_COLUMNS} FROM close_dispositions d ORDER BY d.key FOR UPDATE").fetchall()
    return sorted((_body(r) for r in rows), key=lambda d: (d["sort_order"], d["key"]))


def label_taken(conn: psycopg.Connection, label: str, *, except_key: str | None = None) -> bool:
    """Same rule as the unique index close_dispositions_label_idx."""
    row = conn.execute(
        """
        SELECT 1 FROM close_dispositions
        WHERE lower(btrim(label)) = lower(btrim(%s)) AND key IS DISTINCT FROM %s
        """,
        (label, except_key),
    ).fetchone()
    return row is not None


def used_count(conn: psycopg.Connection, key: str) -> int:
    row = conn.execute("SELECT count(*) AS n FROM tickets WHERE close_disposition = %s", (key,)).fetchone()
    return int(row["n"])


def create(conn: psycopg.Connection, *, label: str, needs_note: bool) -> dict[str, Any]:
    """New option, active, placed last; the key is c<number> from close_dispositions_key_seq."""
    row = conn.execute(
        f"""
        INSERT INTO close_dispositions AS d (key, label, needs_note, sort_order)
        VALUES ('c' || nextval('close_dispositions_key_seq')::text, %s, %s,
                (SELECT COALESCE(max(sort_order), 0) + 1 FROM close_dispositions))
        RETURNING {_COLUMNS}
        """,
        (label, needs_note),
    ).fetchone()
    return _body(row)


def update(conn: psycopg.Connection, key: str, changes: dict[str, Any]) -> dict[str, Any]:
    """Set some of label / needs_note / active (column names come from this fixed list only)."""
    allowed = ("label", "needs_note", "active")
    sets = [f"{col} = %({col})s" for col in allowed if col in changes]
    params = {col: changes[col] for col in allowed if col in changes}
    params["key"] = key
    row = conn.execute(
        f"""
        UPDATE close_dispositions AS d SET {", ".join(sets + ["updated_at = now()"])}
        WHERE d.key = %(key)s
        RETURNING {_COLUMNS}
        """,
        params,
    ).fetchone()
    return _body(row)


def set_order(conn: psycopg.Connection, keys: list[str]) -> int:
    """sort_order = position in `keys` (1-based); returns the number of rows that moved."""
    return conn.execute(
        """
        UPDATE close_dispositions AS d SET sort_order = o.n, updated_at = now()
        FROM unnest(%s::text[]) WITH ORDINALITY AS o(key, n)
        WHERE d.key = o.key AND d.sort_order <> o.n
        """,
        (keys,),
    ).rowcount


def delete(conn: psycopg.Connection, key: str) -> bool:
    return conn.execute("DELETE FROM close_dispositions WHERE key = %s", (key,)).rowcount == 1
