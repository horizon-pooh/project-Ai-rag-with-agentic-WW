"""/api/admin/staff (search), /api/admin/staff/{id}/role, /api/admin/role-rules*,
/api/admin/departments, /api/admin/stores: role management on the Admin page (admin only;
migration 0011, DESIGN §8 "ความปลอดภัยของการตั้ง role", API_CONTRACT "Roles").

Guards on the server, whatever the web shows: admin only (AdminSession) + the CSRF header; never
the caller's own role; the last active admin cannot lose the role (all admin rows locked before
counting); a role change revokes that person's sessions. The audit row is written by the
database trigger, with the actor set in the same transaction (staff_roles.set_actor).
"""

from __future__ import annotations

import logging
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field

from app.api.staff.deps import AdminSession, csrf_guard
from app.api.staff.errors import ApiError
from app.auth.ldap import department_key
from app.db import connect
from app.repositories import staff_roles, staff_sessions

log = logging.getLogger("line_chat.staff_roles")
router = APIRouter(dependencies=[Depends(csrf_guard)])

OWN_ROLE = "เปลี่ยน role ของตัวเองไม่ได้"
LAST_ADMIN = "ต้องมีผู้ดูแลระบบ (admin) ที่ใช้งานได้อย่างน้อย 1 คน"
DEPARTMENT_MAX = 128  # role_rules.department CHECK (migration 0011)


def staff_row_body(r: dict[str, Any]) -> dict[str, Any]:
    """StaffRow (API_CONTRACT "Roles")."""
    return {
        "id": r["id"],
        "ad_domain": r["ad_domain"],
        "ad_username": r["ad_username"],
        "employee_id": r["employee_id"],
        "name": r["name"],
        "department": r["department"],
        "title": r["title"],
        "office": r["office"],
        "org_code": r["org_code"],
        # API keys = column names: staff_users.store_id, store.store_name, store.active (null = no match)
        "store_id": r["store_id"],
        "store_name": r["store_name"],
        "store_active": r["store_active"],
        "role": r["role"],
        "source": r["role_source"],
        "active": r["active"],
        "last_login_at": r["last_login_at"],
    }


def staff_row(staff_id: int) -> dict[str, Any]:
    with connect() as conn:
        row = staff_roles.get_row(conn, staff_id)
    if row is None:
        raise ApiError(404, "not_found")
    return staff_row_body(row)


def rule_body(r: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": r["id"],
        "department": r["department"],
        "role": r["role"],
        "active": r["active"],
        "created_by": {"id": r["created_by_id"], "name": r["created_by_name"]} if r["created_by_id"] else None,
        "created_at": r["created_at"],
        "updated_at": r["updated_at"],
    }


# ---- staff -----------------------------------------------------------------------------------

RoleFilter = Literal["admin", "user", "dev", "none", "special"]


@router.get("/api/admin/staff")
def list_staff(
    session: AdminSession,
    q: Annotated[str | None, Query(max_length=100)] = None,
    store_id: Annotated[str | None, Query(max_length=16)] = None,  # store.store, e.g. S017
    role: RoleFilter | None = None,
    source: Literal["auto", "manual"] | None = None,
    active: bool | None = None,
    cursor: Annotated[str | None, Query(max_length=20)] = None,
) -> dict[str, Any]:
    roles = ["admin", "dev"] if role == "special" else [role] if role else None
    with connect() as conn:
        page = staff_roles.search_staff(
            conn, q=q, store_id=store_id, roles=roles, source=source, active=active, cursor=cursor
        )
    return {"items": [staff_row_body(r) for r in page.items], "next_cursor": page.next_cursor}


class RoleBody(BaseModel):
    role: Literal["admin", "user", "dev"]


def _change_role(actor_id: int, staff_id: int, manual_role: str | None) -> dict[str, Any]:
    """manual_role None = back to auto (recomputed from role_rules right now and at each login)."""
    if staff_id == actor_id:
        raise ApiError(409, "conflict", OWN_ROLE)
    revoked = 0
    with connect() as conn:
        staff_roles.set_actor(conn, actor_id)
        target = staff_roles.lock_admins_and(conn, staff_id)
        if target is None:
            raise ApiError(404, "not_found")
        if manual_role is None:
            role = staff_roles.auto_role(conn, target["department"], target["store_id"])
            source = "auto" if role else None
        else:
            role, source = manual_role, "manual"
        if target["role"] == "admin" and role != "admin" and staff_roles.other_active_admins(conn, staff_id) == 0:
            raise ApiError(409, "conflict", LAST_ADMIN)
        changed = (role, source) != (target["role"], target["role_source"])
        if changed:
            staff_roles.set_role(conn, staff_id, role, source)
            if role != target["role"]:
                # pages and the SSE stream were opened with the old role: log in again
                revoked = staff_sessions.revoke_all(conn, staff_id)
        row = staff_roles.get_row(conn, staff_id)
    if changed:
        log.info(
            "staff=%s role %s/%s -> %s/%s by staff=%s (sessions revoked=%d)",
            staff_id, target["role"], target["role_source"], role, source, actor_id, revoked,
        )
    return staff_row_body(row)


@router.put("/api/admin/staff/{staff_id}/role")
def set_role(session: AdminSession, staff_id: int, body: RoleBody) -> dict[str, Any]:
    return _change_role(session.staff.id, staff_id, body.role)


@router.delete("/api/admin/staff/{staff_id}/role")
def reset_role(session: AdminSession, staff_id: int) -> dict[str, Any]:
    return _change_role(session.staff.id, staff_id, None)


# ---- role rules --------------------------------------------------------------------------------

class RuleCreate(BaseModel):
    department: str = Field(min_length=1, max_length=400)


class RulePatch(BaseModel):
    active: bool


@router.get("/api/admin/role-rules")
def list_rules(session: AdminSession) -> dict[str, Any]:
    with connect() as conn:
        rows = staff_roles.list_rules(conn)
    return {"items": [rule_body(r) for r in rows]}


@router.post("/api/admin/role-rules", status_code=201)
def create_rule(session: AdminSession, body: RuleCreate) -> dict[str, Any]:
    department = department_key(body.department)
    if not department or len(department) > DEPARTMENT_MAX or any(ch < " " for ch in department):
        raise ApiError(400, "bad_request", f"ชื่อแผนกต้องยาว 1-{DEPARTMENT_MAX} ตัวอักษร บรรทัดเดียว")
    with connect() as conn:
        staff_roles.set_actor(conn, session.staff.id)
        rule_id = staff_roles.create_rule(conn, department, session.staff.id)
        if rule_id is None:
            raise ApiError(409, "conflict", "แผนกนี้มีกฎอยู่แล้ว")
        row = staff_roles.get_rule(conn, rule_id)
    log.info("role_rule=%s created by staff=%s", rule_id, session.staff.id)
    return rule_body(row)


@router.patch("/api/admin/role-rules/{rule_id}")
def update_rule(session: AdminSession, rule_id: int, body: RulePatch) -> dict[str, Any]:
    with connect() as conn:
        staff_roles.set_actor(conn, session.staff.id)
        if staff_roles.get_rule(conn, rule_id) is None:
            raise ApiError(404, "not_found")
        staff_roles.set_rule_active(conn, rule_id, body.active)
        row = staff_roles.get_rule(conn, rule_id)
    log.info("role_rule=%s active=%s by staff=%s", rule_id, body.active, session.staff.id)
    return rule_body(row)


@router.delete("/api/admin/role-rules/{rule_id}", status_code=204)
def delete_rule(session: AdminSession, rule_id: int) -> Response:
    with connect() as conn:
        staff_roles.set_actor(conn, session.staff.id)
        if not staff_roles.delete_rule(conn, rule_id):
            raise ApiError(404, "not_found")
    log.info("role_rule=%s deleted by staff=%s", rule_id, session.staff.id)
    return Response(status_code=204)


@router.get("/api/admin/departments")
def departments(session: AdminSession, q: Annotated[str | None, Query(max_length=100)] = None) -> dict[str, Any]:
    with connect() as conn:
        return {"items": staff_roles.departments(conn, q)}


@router.get("/api/admin/stores")
def stores(session: AdminSession) -> dict[str, Any]:
    """Every row of the `store` table for the Admin filters (keys = column names)."""
    with connect() as conn:
        return {"items": staff_roles.stores(conn)}
