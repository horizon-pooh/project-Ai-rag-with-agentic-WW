"""/api/admin/staff/{id}/block|unblock and /api/admin/dispositions*: Admin page (role admin only,
API_CONTRACT "Admin", STRUCTURE_UX §4 #5).

The staff list and roles are in app/api/staff/roles.py (migration 0011). Blocking revokes the
person's live sessions at once (their open SSE stream ends at its next ping). Close-case options: add / rename / needs_note / hide / reorder / delete
(app/services/dispositions.py). Every change goes to admin_audit_log.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any, TypeVar

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field, field_validator

from app.api.staff.deps import AdminSession, csrf_guard
from app.api.staff.errors import ApiError
from app.api.staff.roles import staff_row
from app.db import connect
from app.repositories import staff as staff_repo
from app.repositories import staff_sessions
from app.services import dispositions
from app.services.dispositions import DispositionError

log = logging.getLogger("line_chat.staff_admin")
router = APIRouter(dependencies=[Depends(csrf_guard)])


def _set_active(staff_id: int, actor_id: int, active: bool) -> None:
    revoked = 0
    with connect() as conn:
        target = staff_repo.get_staff_for_update(conn, staff_id)
        if target is None:
            raise ApiError(404, "not_found")
        if not active and target.id == actor_id:
            raise ApiError(409, "conflict", "บล็อกบัญชีของตัวเองไม่ได้")
        if target.active == active:
            return  # already so: no change, no audit row
        staff_repo.set_active(conn, staff_id, active)
        staff_repo.write_audit(
            conn,
            actor_staff_id=actor_id,
            action="staff_unblocked" if active else "staff_blocked",
            target_type="staff_user",
            target_id=str(staff_id),
            before={"active": not active},
            after={"active": active},
        )
        if not active:
            revoked = staff_sessions.revoke_all(conn, staff_id)
    log.info("staff=%s %s by staff=%s (sessions revoked=%d)", staff_id, "unblocked" if active else "blocked", actor_id, revoked)


@router.post("/api/admin/staff/{staff_id}/block")
def block(session: AdminSession, staff_id: int) -> dict[str, Any]:
    _set_active(staff_id, session.staff.id, active=False)
    return staff_row(staff_id)


@router.post("/api/admin/staff/{staff_id}/unblock")
def unblock(session: AdminSession, staff_id: int) -> dict[str, Any]:
    _set_active(staff_id, session.staff.id, active=True)
    return staff_row(staff_id)


# ---- close-case options (API_CONTRACT "Admin" /api/admin/dispositions*) ---------------------

LABEL_MAX = 100  # close_dispositions.label CHECK (migration 0005)
T = TypeVar("T")


def _label(value: str) -> str:
    value = value.strip()
    if not value or len(value) > LABEL_MAX:
        raise ValueError("label must be 1-100 characters")
    if any(ch < " " or ch == "" for ch in value):
        raise ValueError("label must be one line")
    return value


class DispositionCreate(BaseModel):
    label: str = Field(max_length=400)
    needs_note: bool = False

    @field_validator("label")
    @classmethod
    def _check_label(cls, value: str) -> str:
        return _label(value)


class DispositionPatch(BaseModel):
    """Any of the three; a missing or null field is left as it is."""
    label: str | None = Field(default=None, max_length=400)
    needs_note: bool | None = None
    active: bool | None = None

    @field_validator("label")
    @classmethod
    def _check_label(cls, value: str | None) -> str | None:
        return None if value is None else _label(value)


class DispositionOrder(BaseModel):
    keys: list[str] = Field(min_length=1, max_length=200)


def _run(fn: Callable[[], T]) -> T:
    try:
        return fn()
    except DispositionError as exc:
        code = {400: "bad_request", 404: "not_found", 409: "conflict"}.get(exc.status, "bad_request")
        raise ApiError(exc.status, code, exc.message) from None


@router.get("/api/admin/dispositions")
def list_dispositions(session: AdminSession) -> dict[str, Any]:
    return {"items": dispositions.list_for_admin()}


@router.post("/api/admin/dispositions", status_code=201)
def create_disposition(session: AdminSession, body: DispositionCreate) -> dict[str, Any]:
    return _run(lambda: dispositions.create(label=body.label, needs_note=body.needs_note, actor_id=session.staff.id))


@router.post("/api/admin/dispositions/order")
def reorder_dispositions(session: AdminSession, body: DispositionOrder) -> dict[str, Any]:
    return {"items": _run(lambda: dispositions.reorder(body.keys, actor_id=session.staff.id))}


@router.patch("/api/admin/dispositions/{key}")
def update_disposition(session: AdminSession, key: str, body: DispositionPatch) -> dict[str, Any]:
    changes = body.model_dump(exclude_none=True)
    return _run(lambda: dispositions.update(key, changes, actor_id=session.staff.id))


@router.delete("/api/admin/dispositions/{key}", status_code=204)
def delete_disposition(session: AdminSession, key: str) -> Response:
    _run(lambda: dispositions.delete(key, actor_id=session.staff.id))
    return Response(status_code=204)
