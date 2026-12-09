"""Close-case options (API_CONTRACT "Disposition", Admin /api/admin/dispositions*).

Admins add / rename / hide / reorder / delete options in the web; staff pick one when closing
a ticket (app/services/staff_tickets.close checks it in the same transaction). Every change
locks all option rows first (repositories.dispositions.lock_all) and writes admin_audit_log.
Logs carry keys and counts only.
"""

from __future__ import annotations

import logging
from typing import Any

import psycopg

from app.db import connect
from app.repositories import dispositions as repo
from app.repositories.staff import write_audit

log = logging.getLogger("line_chat.dispositions")

_TARGET = "close_disposition"


class DispositionError(Exception):
    """A refused admin change; `status` is the HTTP status the API answers (400 / 404 / 409)."""

    def __init__(self, status: int, message: str | None = None) -> None:
        super().__init__(status)
        self.status = status
        self.message = message


def _not_found() -> DispositionError:
    return DispositionError(404)


def _duplicate() -> DispositionError:
    return DispositionError(409, "มีตัวเลือกชื่อนี้อยู่แล้ว")


def _last_active() -> DispositionError:
    return DispositionError(409, "ต้องมีตัวเลือกที่ใช้งานอยู่อย่างน้อย 1 รายการ")


def _audit_view(d: dict[str, Any]) -> dict[str, Any]:
    return {"key": d["key"], "label": d["label"], "needs_note": d["needs_note"], "active": d["active"]}


# ---- reads -----------------------------------------------------------------------------------

def list_options() -> list[dict[str, Any]]:
    """GET /api/dispositions: all options, inactive included (old tickets need their label)."""
    with connect() as conn:
        return repo.list_all(conn)


def list_for_admin() -> list[dict[str, Any]]:
    with connect() as conn:
        return repo.list_all(conn, with_usage=True)


# ---- admin writes ----------------------------------------------------------------------------

def create(*, label: str, needs_note: bool, actor_id: int) -> dict[str, Any]:
    try:
        with connect() as conn:
            repo.lock_all(conn)
            if repo.label_taken(conn, label):
                raise _duplicate()
            created = repo.create(conn, label=label, needs_note=needs_note)
            write_audit(conn, actor_staff_id=actor_id, action="disposition_created", target_type=_TARGET,
                        target_id=created["key"], before=None, after=_audit_view(created))
    except psycopg.errors.UniqueViolation:
        raise _duplicate() from None
    log.info("disposition=%s created by staff=%s", created["key"], actor_id)
    return created


def update(key: str, changes: dict[str, Any], *, actor_id: int) -> dict[str, Any]:
    """`changes` = some of label / needs_note / active; values equal to the stored ones are no change."""
    try:
        with connect() as conn:
            rows = repo.lock_all(conn)
            current = next((d for d in rows if d["key"] == key), None)
            if current is None:
                raise _not_found()
            changes = {k: v for k, v in changes.items() if v is not None and current.get(k) != v}
            if not changes:
                return current  # nothing to change: no audit row
            if "label" in changes and repo.label_taken(conn, changes["label"], except_key=key):
                raise _duplicate()
            if changes.get("active") is False and not any(d["active"] for d in rows if d["key"] != key):
                raise _last_active()
            updated = repo.update(conn, key, changes)
            write_audit(conn, actor_staff_id=actor_id, action="disposition_updated", target_type=_TARGET,
                        target_id=key, before=_audit_view(current), after=_audit_view(updated))
    except psycopg.errors.UniqueViolation:
        raise _duplicate() from None
    log.info("disposition=%s updated by staff=%s (fields=%s)", key, actor_id, ",".join(sorted(changes)))
    return updated


def reorder(keys: list[str], *, actor_id: int) -> list[dict[str, Any]]:
    """`keys` = every option key exactly once, in the new order."""
    with connect() as conn:
        rows = repo.lock_all(conn)
        old = [d["key"] for d in rows]
        if len(keys) != len(set(keys)) or set(keys) != set(old):
            raise DispositionError(400, "รายการตัวเลือกไม่ครบหรือซ้ำ กรุณาโหลดหน้าใหม่")
        moved = repo.set_order(conn, keys)
        if moved and keys != old:
            write_audit(conn, actor_staff_id=actor_id, action="disposition_reordered", target_type=_TARGET,
                        target_id=None, before={"keys": old}, after={"keys": keys})
        items = repo.list_all(conn, with_usage=True)
    if moved:
        log.info("dispositions reordered by staff=%s (moved=%d)", actor_id, moved)
    return items


def delete(key: str, *, actor_id: int) -> None:
    """Only an option no ticket used; a used one is hidden with active=false instead."""
    try:
        with connect() as conn:
            rows = repo.lock_all(conn)
            current = next((d for d in rows if d["key"] == key), None)
            if current is None:
                raise _not_found()
            if repo.used_count(conn, key):
                raise DispositionError(409, "มีเคสที่ปิดด้วยตัวเลือกนี้แล้ว ลบไม่ได้ ให้ปิดการใช้งานแทน")
            if current["active"] and not any(d["active"] for d in rows if d["key"] != key):
                raise _last_active()
            repo.delete(conn, key)
            write_audit(conn, actor_staff_id=actor_id, action="disposition_deleted", target_type=_TARGET,
                        target_id=key, before=_audit_view(current), after=None)
    except psycopg.errors.ForeignKeyViolation:
        # a ticket was closed with it between the count and the delete (backstop: FK RESTRICT)
        raise DispositionError(409, "มีเคสที่ปิดด้วยตัวเลือกนี้แล้ว ลบไม่ได้ ให้ปิดการใช้งานแทน") from None
    log.info("disposition=%s deleted by staff=%s", key, actor_id)
