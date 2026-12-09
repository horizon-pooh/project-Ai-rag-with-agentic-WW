"""staff_users + admin_audit_log (DESIGN §8, STRUCTURE_UX §9.2).

AD is the source of the identity columns: each login copies the AD record and sets `store_id`
= the store whose ad_org_code is the person's organisation code (else whose ad_office_name is
their office), NULL = none (0008, 0010, 0014), so later requests join by the key instead of
comparing text. The app owns `active` (block/unblock) and, since migration 0011, `role` +
`role_source` (DESIGN §8 "role หลัง 0011"; the role 'staff' is called 'user' since 0014):

    role_source manual  -> kept as it is (admin / dev / user set on the Admin page)
    otherwise           -> user (auto) when the AD department is an active role_rules row and the
                           person's store is active; else NULL = no access (login says not_allowed)

Role changes are written to admin_audit_log by a database trigger, not here.
Staff rows are never deleted, only blocked (STRUCTURE_UX §9.1 #7).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from app.auth.ldap import AdUser, department_key

_COLUMNS = "id, ad_domain, ad_username, name, name_th, department, title, office, role, active, last_login_at"


@dataclass(frozen=True)
class StaffRecord:
    id: int
    ad_domain: str
    ad_username: str
    name: str | None
    name_th: str | None
    department: str | None
    title: str | None
    office: str | None
    role: str | None  # admin | user | dev; None = no access yet
    active: bool
    last_login_at: datetime | None

    @property
    def display_name(self) -> str:
        return self.name or self.name_th or self.ad_username


def staff_from_row(row: dict[str, Any]) -> StaffRecord:
    return StaffRecord(**{k: row[k] for k in StaffRecord.__dataclass_fields__})


def sync_from_ad(conn: psycopg.Connection, user: AdUser) -> StaffRecord:
    """Insert or refresh the staff row by objectGUID (usernames can be reused, the GUID cannot)
    and work out the role (module docstring). The caller refuses a login whose role is None.

    `last_login_at` only moves for an active account; a blocked person's AD data is still
    refreshed so the Admin page shows what AD says today.
    """
    guid = uuid.UUID(user.guid)
    params = {"org_code": user.org_code, "office": user.office, "dept": department_key(user.department)}
    # The store with the person's organisation code, else the one with their office name; an
    # active store first. auto_user: their department has an active rule and that store is active.
    found = conn.execute(
        """
        SELECT s.store AS store_id,
               coalesce(s.active, false)
               AND EXISTS (SELECT 1 FROM role_rules r WHERE r.active AND r.department = %(dept)s)
                   AS auto_user
        FROM (SELECT 1) AS one
        LEFT JOIN LATERAL (
            SELECT s.store, s.active FROM store s
            WHERE s.ad_org_code = %(org_code)s::text OR s.ad_office_name = btrim(%(office)s::text)
            ORDER BY s.active DESC, (s.ad_org_code IS NOT DISTINCT FROM %(org_code)s::text) DESC, s.store
            LIMIT 1
        ) AS s ON true
        """,
        params,
    ).fetchone()
    auto = found["auto_user"] and bool(params["dept"])
    row = conn.execute(
        f"""
        INSERT INTO staff_users
            (ad_guid, ad_domain, ad_username, employee_id, name, name_th, email,
             department, title, office, org_code, store_id, role, role_source, ad_synced_at, last_login_at)
        VALUES (%(guid)s, %(domain)s, %(username)s, %(employee_id)s, %(name)s, %(name_th)s, %(email)s,
                %(department)s, %(title)s, %(office)s, %(org_code)s, %(store_id)s,
                %(role)s, %(role_source)s, now(), now())
        ON CONFLICT (ad_guid) DO UPDATE SET
            ad_domain = EXCLUDED.ad_domain,
            ad_username = EXCLUDED.ad_username,
            employee_id = EXCLUDED.employee_id,
            name = EXCLUDED.name,
            name_th = EXCLUDED.name_th,
            email = EXCLUDED.email,
            department = EXCLUDED.department,
            title = EXCLUDED.title,
            office = EXCLUDED.office,
            org_code = EXCLUDED.org_code,
            store_id = EXCLUDED.store_id,
            -- manual roles are the admin's decision: a login never overwrites them
            role = CASE WHEN staff_users.role_source = 'manual' THEN staff_users.role ELSE EXCLUDED.role END,
            role_source = CASE WHEN staff_users.role_source = 'manual' THEN 'manual' ELSE EXCLUDED.role_source END,
            ad_synced_at = now(),
            last_login_at = CASE WHEN staff_users.active THEN now() ELSE staff_users.last_login_at END
        RETURNING {_COLUMNS}
        """,
        {
            "guid": guid,
            "domain": user.domain,
            "username": user.username,
            "employee_id": user.employee_id,
            "name": user.display_name,
            "name_th": user.name_th,
            "email": user.email,
            "department": user.department,
            "title": user.title,
            "office": user.office,
            "org_code": user.org_code,
            "store_id": found["store_id"],
            "role": "user" if auto else None,
            "role_source": "auto" if auto else None,
        },
    ).fetchone()
    return staff_from_row(row)


def get_staff_for_update(conn: psycopg.Connection, staff_id: int) -> StaffRecord | None:
    row = conn.execute(f"SELECT {_COLUMNS} FROM staff_users WHERE id = %s FOR UPDATE", (staff_id,)).fetchone()
    return staff_from_row(row) if row else None


def set_active(conn: psycopg.Connection, staff_id: int, active: bool) -> StaffRecord:
    row = conn.execute(
        f"UPDATE staff_users SET active = %s WHERE id = %s RETURNING {_COLUMNS}", (active, staff_id)
    ).fetchone()
    return staff_from_row(row)


def write_audit(
    conn: psycopg.Connection,
    *,
    actor_staff_id: int | None,
    action: str,
    target_type: str,
    target_id: str | None,
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
) -> None:
    """Append to admin_audit_log (append-only by trigger); its `user_id` column = `actor_staff_id`,
    None = the system."""
    conn.execute(
        """
        INSERT INTO admin_audit_log (user_id, action, target_type, target_id, before, after)
        VALUES (%s, %s, %s, %s, %s, %s)
        """,
        (
            actor_staff_id,
            action,
            target_type,
            target_id,
            Jsonb(before) if before is not None else None,
            Jsonb(after) if after is not None else None,
        ),
    )
