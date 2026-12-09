"""/api/tickets* and /api/dispositions (API_CONTRACT "Tickets").

Validation, RBAC and store scope only; the work is in app/services/staff_tickets.py, which
sends every state change through the handoff core. The field cipher (names, phones) and
sendGuard are loaded once at start-up (app/main.py) and taken from app.state.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field, field_validator

from app.api.staff.deps import AdminSession, SupportSession, csrf_guard, store_scope
from app.api.staff.errors import ApiError
from app.privacy.crypto import FieldCipher
from app.repositories.tickets import Tab
from app.services import dispositions as disposition_service
from app.services import staff_tickets

router = APIRouter(dependencies=[Depends(csrf_guard)])


NOTE_MAX = 500  # tickets.close_note CHECK (migration 0005)


class CloseBody(BaseModel):
    disposition: str = Field(min_length=1, max_length=100)
    # 1-500 chars after trimming; blank = no note. Never logged (may hold customer details);
    # a validation error names the field only (errors._validation).
    note: str | None = Field(default=None, max_length=2000)

    @field_validator("disposition")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("disposition is blank")
        return value

    @field_validator("note")
    @classmethod
    def _trim_note(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if len(value) > NOTE_MAX:
            raise ValueError("note is too long")
        return value or None


class MessageBody(BaseModel):
    text: str = Field(min_length=1, max_length=5000)

    @field_validator("text")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("text is blank")
        return value


def _cipher(request: Request) -> FieldCipher:
    return request.app.state.cipher


@router.get("/api/tickets")
def list_tickets(
    request: Request,
    session: SupportSession,
    tab: Tab = "waiting",
    q: Annotated[str | None, Query(max_length=100)] = None,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> dict[str, Any]:
    page = staff_tickets.list_tickets(
        _cipher(request),
        tab=tab, staff_id=session.staff.id, store_id=store_scope(session), q=q, cursor=cursor, limit=50
    )
    return {"items": page.items, "next_cursor": page.next_cursor}


@router.get("/api/tickets/counts")
def ticket_counts(session: SupportSession) -> dict[str, int]:
    """Numbers for the "รอรับ" / "ของฉัน" counters (declared before /api/tickets/{ticket_id})."""
    return staff_tickets.counts(staff_id=session.staff.id, store_id=store_scope(session))


@router.get("/api/tickets/{ticket_id}")
def get_ticket(request: Request, session: SupportSession, ticket_id: int) -> dict[str, Any]:
    return staff_tickets.get_ticket(_cipher(request), ticket_id, store_id=store_scope(session))


@router.get("/api/tickets/{ticket_id}/messages")
def list_messages(
    session: SupportSession,
    ticket_id: int,
    before: Annotated[int | None, Query(ge=1)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> dict[str, Any]:
    return staff_tickets.list_messages(ticket_id, store_id=store_scope(session), before=before, limit=limit)


@router.post("/api/tickets/{ticket_id}/claim")
def claim(request: Request, session: SupportSession, ticket_id: int) -> dict[str, Any]:
    return staff_tickets.claim(_cipher(request), ticket_id, staff_id=session.staff.id, store_id=store_scope(session))


@router.post("/api/tickets/{ticket_id}/release")
def release(request: Request, session: SupportSession, ticket_id: int) -> dict[str, Any]:
    return staff_tickets.release(_cipher(request), ticket_id, staff_id=session.staff.id, store_id=store_scope(session))


@router.post("/api/tickets/{ticket_id}/close")
def close(request: Request, session: SupportSession, ticket_id: int, body: CloseBody) -> dict[str, Any]:
    try:
        return staff_tickets.close(
            _cipher(request),
            request.app.state.send_guard,
            ticket_id,
            staff_id=session.staff.id,
            store_id=store_scope(session),
            disposition=body.disposition,
            note=body.note,
        )
    except staff_tickets.BadClose as exc:
        raise ApiError(400, "bad_request", str(exc)) from None


@router.post("/api/tickets/{ticket_id}/messages")
def send_message(request: Request, session: SupportSession, ticket_id: int, body: MessageBody) -> dict[str, Any]:
    return staff_tickets.send_message(
        request.app.state.send_guard,
        ticket_id,
        staff_id=session.staff.id,
        store_id=store_scope(session),
        text=body.text,
    )


@router.post("/api/tickets/{ticket_id}/messages/{message_id}/retry")
def retry_message(request: Request, session: SupportSession, ticket_id: int, message_id: int) -> dict[str, Any]:
    return staff_tickets.retry_message(
        request.app.state.send_guard, ticket_id, message_id, staff_id=session.staff.id, store_id=store_scope(session)
    )


@router.post("/api/tickets/{ticket_id}/reveal-mobile")
def reveal_mobile(request: Request, session: AdminSession, ticket_id: int) -> dict[str, Any]:
    return {"mobile": staff_tickets.reveal_mobile(_cipher(request), ticket_id, actor_staff_id=session.staff.id)}


@router.get("/api/dispositions")
def dispositions(session: SupportSession) -> dict[str, Any]:
    """All options, inactive included (old tickets need their label); the dialog shows active ones."""
    return {"items": disposition_service.list_options()}
