"""Roles on the Admin page: staff search, role changes, role_rules (migration 0011, DESIGN §8,
API_CONTRACT "Roles").

Every role or rule change is written to admin_audit_log by the database triggers; the caller
names the actor first with set_actor() in the same transaction.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import Any

import psycopg

from app.auth.ldap import department_key

ROLES = ("admin", "user", "dev")

_ROW = """
SELECT u.id, u.ad_domain, u.ad_username, u.employee_id,
       coalesce(u.name, u.name_th, u.ad_username) AS name,
       u.department, u.title, u.office, u.org_code,
       s.store AS store_id, s.store_name, s.active AS store_active,
       u.role, u.role_source, u.active, u.last_login_at
FROM staff_users u
LEFT JOIN store s ON s.store = u.store_id
"""


def set_actor(conn: psycopg.Connection, staff_id: int | None) -> None:
    """Who the audit triggers record for the rest of this transaction (None = the system);
    admin_audit_log.user_id (migration 0014: setting app.actor_user_id)."""
    conn.execute("SELECT set_config('app.actor_user_id', %s, true)", ("" if staff_id is None else str(staff_id),))


def _like(text: str) -> str:
    return "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


@dataclass(frozen=True)
class StaffPage:
    items: list[dict[str, Any]]
    next_cursor: str | None


def search_staff(
    conn: psycopg.Connection,
    *,
    q: str | None,
    store_id: str | None,
    roles: list[str] | None,
    source: str | None,
    active: bool | None,
    cursor: str | None,
    limit: int = 50,
) -> StaffPage:
    """Newest login first. `roles` may hold "none" (= no role yet). `cursor` is an opaque offset."""
    where: list[str] = []
    params: dict[str, Any] = {}
    q = (q or "").strip()
    if q:
        where.append(
            "(u.name ILIKE %(pat)s OR u.name_th ILIKE %(pat)s OR u.ad_username ILIKE %(pat)s"
            " OR u.employee_id = %(q)s)"
        )
        params.update(pat=_like(q), q=q)
    if store_id is not None:
        where.append("u.store_id = %(store)s")
        params["store"] = store_id
    if roles:
        named = [r for r in roles if r in ROLES]
        parts = []
        if named:
            parts.append("u.role = ANY(%(roles)s)")
            params["roles"] = named
        if "none" in roles:
            parts.append("u.role IS NULL")
        where.append("(" + " OR ".join(parts) + ")")
    if source is not None:
        where.append("u.role_source = %(source)s")
        params["source"] = source
    if active is not None:
        where.append("u.active = %(active)s")
        params["active"] = active
    try:
        offset = max(0, int(cursor)) if cursor else 0
    except ValueError:
        offset = 0
    params.update(limit=limit + 1, offset=offset)
    rows = conn.execute(
        _ROW
        + (" WHERE " + " AND ".join(where) if where else "")
        + " ORDER BY u.last_login_at DESC NULLS LAST, u.id DESC LIMIT %(limit)s OFFSET %(offset)s",
        params,
    ).fetchall()
    has_more = len(rows) > limit
    return StaffPage(items=rows[:limit], next_cursor=str(offset + limit) if has_more else None)


def get_row(conn: psycopg.Connection, staff_id: int) -> dict[str, Any] | None:
    return conn.execute(_ROW + " WHERE u.id = %s", (staff_id,)).fetchone()


def lock_admins_and(conn: psycopg.Connection, staff_id: int) -> dict[str, Any] | None:
    """Lock every admin row, then the target (always in id order, so two admins changing roles at
    once wait for each other instead of both passing the "last admin" count)."""
    conn.execute("SELECT id FROM staff_users WHERE role = 'admin' ORDER BY id FOR UPDATE")
    return conn.execute(
        "SELECT id, role, role_source, active, department, store_id FROM staff_users WHERE id = %s FOR UPDATE",
        (staff_id,),
    ).fetchone()


def other_active_admins(conn: psycopg.Connection, staff_id: int) -> int:
    return conn.execute(
        "SELECT count(*) AS n FROM staff_users WHERE role = 'admin' AND active AND id <> %s", (staff_id,)
    ).fetchone()["n"]


def auto_role(conn: psycopg.Connection, department: str | None, store_id: str | None) -> str | None:
    """What a login would give from role_rules today: 'user' or None (same rule as staff.sync_from_ad)."""
    key = department_key(department)
    if not key or store_id is None:
        return None
    row = conn.execute(
        """
        SELECT EXISTS (SELECT 1 FROM role_rules WHERE active AND department = %s)
               AND EXISTS (SELECT 1 FROM store WHERE store = %s AND active) AS ok
        """,
        (key, store_id),
    ).fetchone()
    return "user" if row["ok"] else None


def set_role(conn: psycopg.Connection, staff_id: int, role: str | None, source: str | None) -> None:
    conn.execute("UPDATE staff_users SET role = %s, role_source = %s WHERE id = %s", (role, source, staff_id))


# ---- role_rules --------------------------------------------------------------------------------

_RULE = """
SELECT r.id, r.department, r.role, r.active, r.created_at, r.updated_at,
       c.id AS created_by_id, coalesce(c.name, c.name_th, c.ad_username) AS created_by_name
FROM role_rules r
LEFT JOIN staff_users c ON c.id = r.created_by
"""


def list_rules(conn: psycopg.Connection) -> list[dict[str, Any]]:
    return conn.execute(_RULE + " ORDER BY r.active DESC, lower(r.department), r.id").fetchall()


def get_rule(conn: psycopg.Connection, rule_id: int) -> dict[str, Any] | None:
    return conn.execute(_RULE + " WHERE r.id = %s", (rule_id,)).fetchone()


def create_rule(conn: psycopg.Connection, department: str, created_by: int) -> int | None:
    """New rule id, or None when the department already has a rule."""
    row = conn.execute(
        """
        INSERT INTO role_rules (department, created_by) VALUES (%s, %s)
        ON CONFLICT (department) DO NOTHING RETURNING id
        """,
        (department, created_by),
    ).fetchone()
    return row["id"] if row else None


def set_rule_active(conn: psycopg.Connection, rule_id: int, active: bool) -> bool:
    return (
        conn.execute(
            "UPDATE role_rules SET active = %s, updated_at = now() WHERE id = %s AND active <> %s",
            (active, rule_id, active),
        ).rowcount
        > 0
    )


def delete_rule(conn: psycopg.Connection, rule_id: int) -> bool:
    return conn.execute("DELETE FROM role_rules WHERE id = %s", (rule_id,)).rowcount > 0


def departments(conn: psycopg.Connection, q: str | None, limit: int = 200) -> list[dict[str, Any]]:
    """Department keys seen at login (branch code removed), most people first, so a rule is picked
    from real AD names. The key is computed in Python (department_key), so this groups twice."""
    rows = conn.execute(
        """
        SELECT department, count(*) AS people, count(role) AS with_role
        FROM staff_users WHERE department IS NOT NULL GROUP BY department
        """
    ).fetchall()
    rules = {r["department"]: r["active"] for r in conn.execute("SELECT department, active FROM role_rules")}
    people: dict[str, int] = defaultdict(int)
    with_role: dict[str, int] = defaultdict(int)
    for r in rows:
        key = department_key(r["department"])
        if key:
            people[key] += r["people"]
            with_role[key] += r["with_role"]
    needle = (q or "").strip().lower()
    items = [
        {
            "department": key,
            "people": people[key],
            "with_role": with_role[key],
            "has_rule": key in rules,
            "rule_active": rules.get(key),
        }
        for key in people
        if not needle or needle in key.lower()
    ]
    items.sort(key=lambda d: (-d["people"], d["department"].lower()))
    return items[:limit]


def stores(conn: psycopg.Connection) -> list[dict[str, Any]]:
    """Every store for the Admin filters; keys = column names (API_CONTRACT StoreRef)."""
    return conn.execute(
        "SELECT store, store_name, active FROM store ORDER BY active DESC, store_name, store"
    ).fetchall()
