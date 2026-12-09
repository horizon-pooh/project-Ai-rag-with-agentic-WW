"""Staff actions on tickets (STRUCTURE_UX §7 #10, "เส้นแบ่งที่ห้ามข้าม").

The Staff API never changes conversation state itself: claim / release / close become
handoff events, `app.core.handoff.decide` says what changes, and the ticket repository applies
that Decision in the same transaction (conditional UPDATE, first one wins; it also writes the
ticket event and the staff notification). A customer-facing reply (close) and every staff
reply leave only through sendGuard, after their message row is committed (STRUCTURE_UX §9.1 #8).

Names and phones: decrypted here, never in SQL and never logged.
`store_id` None = admin (every store); otherwise the caller's own store (API deps.store_scope).
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from typing import Any

import psycopg

from app.core.handoff import Claim, Close, Event, Release, TicketConflict, decide
from app.db import connect
from app.line import replies
from app.line.client import LineApiError
from app.privacy.crypto import DecryptError, FieldCipher, customer_aad
from app.privacy.phone import normalize_phone
from app.privacy.redact import redact
from app.repositories import dispositions, messages, tickets
from app.repositories.staff_events import notify_staff
from app.repositories.tickets import Tab, TicketPage
from app.services import outbox
from app.services.customer_flow import apply_on_ticket
from app.services.send_guard import SendGuard

log = logging.getLogger("line_chat.staff_tickets")


class TicketNotFound(LookupError):
    """Missing, or outside the user's store."""


class AlreadyClaimed(TicketConflict):
    """Claim lost the race: another staff member holds the ticket."""


class BadClose(ValueError):
    """Close refused before any change: unknown or inactive option, or its required note missing.
    The message is Thai text for the API answer (no note text in it)."""


# ---- shaping -----------------------------------------------------------------------------------

def _customer_name(cipher: FieldCipher, item: dict[str, Any]) -> str | None:
    """The LINE display name (app/services/customer_profiles.py), or None when not fetched, not
    given by LINE, or not decryptable; the web then shows "ลูกค้า #<customer.id>"."""
    name_enc = item.pop("_name_enc", None)
    store_id, line_user_id = item.pop("_name_ref")
    if name_enc is None:
        return None
    try:
        return cipher.open(name_enc, aad=customer_aad(store_id, line_user_id, "name"))
    except DecryptError:
        log.error("ticket=%s customer name cannot be decrypted (key or AAD mismatch)", item.get("id"))
        return None


def _display_text(message: dict[str, Any]) -> None:
    """Non-text customer messages (image, sticker...) show as a short label (API_CONTRACT Message);
    so does a message whose text was emptied by retention (the repository's private key
    `_anonymized`, removed here so it never reaches the API)."""
    anonymized = message.pop("_anonymized", False)
    if message.get("text") is None:
        kind = str(message.get("message_type") or "unknown")
        message["text"] = replies.ANONYMIZED_LABEL if anonymized and kind == "text" else replies.non_text_label(kind)


def _finish(cipher: FieldCipher, item: dict[str, Any]) -> dict[str, Any]:
    item["customer"]["name"] = _customer_name(cipher, item)
    if item.get("last_message"):
        _display_text(item["last_message"])
    return item


# ---- reads -----------------------------------------------------------------------------------

# 2 letters + 5 digits. "AI00001" has the shape but no ticket can have I or O, so it finds nothing.
_TICKET_NO = re.compile(r"[A-Z]{2}[0-9]{5}")


def list_tickets(
    cipher: FieldCipher,
    *,
    tab: Tab,
    staff_id: int,
    store_id: str | None,
    q: str | None,
    cursor: str | None,
    limit: int,
) -> TicketPage:
    """Inbox list. `q` is a ticket number like "AA00001" (tickets.ticket_no, 0018, any case), a full
    phone number (exact match on line_customer.mobile_hash, DESIGN §5) or a name.

    Names are encrypted, so a name search returns nothing for now (DESIGN §5).
    """
    q = (q or "").strip() or None
    ticket_no = q.upper() if q and _TICKET_NO.fullmatch(q.upper()) else None
    digits = normalize_phone(q) if q and ticket_no is None else None
    with connect() as conn:
        page = tickets.list_tickets(
            conn,
            tab=tab,
            staff_id=staff_id,
            store_id=store_id,
            name_query=q if digits is None and ticket_no is None else None,
            mobile_hash=cipher.phone_hash(digits) if digits else None,
            ticket_no=ticket_no,
            cursor=cursor,
            limit=limit,
        )
    return TicketPage(items=[_finish(cipher, item) for item in page.items], next_cursor=page.next_cursor)


def get_ticket(cipher: FieldCipher, ticket_id: int, *, store_id: str | None) -> dict[str, Any]:
    with connect() as conn:
        detail = tickets.get_ticket(conn, ticket_id, store_id=store_id)
    if detail is None:
        raise TicketNotFound(ticket_id)
    return _finish(cipher, detail)


def list_messages(ticket_id: int, *, store_id: str | None, before: int | None, limit: int) -> dict[str, Any]:
    """The customer's whole history across conversations (API_CONTRACT "Customer history").
    Also marks the ticket read up to its newest message (owner's decision 2026-11-05)."""
    with connect() as conn:
        page = tickets.list_messages(conn, ticket_id, store_id=store_id, before=before, limit=limit)
    if page is None:
        raise TicketNotFound(ticket_id)
    items, has_more, conversations = page
    for item in items:
        _display_text(item)
    return {"items": items, "has_more": has_more, "conversations": conversations}


# ---- state changes (through the handoff core) ------------------------------------------------

def _act(
    cipher: FieldCipher,
    ticket_id: int,
    event: Event,
    *,
    staff_id: int,
    store_id: str | None,
    guard: SendGuard | None = None,
    precheck: Callable[[psycopg.Connection], None] | None = None,
) -> dict[str, Any]:
    with connect() as conn:
        if precheck is not None:
            precheck(conn)  # same transaction, before the ticket locks
        state = tickets.lock_state_by_ticket(conn, ticket_id, store_id=store_id)
        if state is None:
            raise TicketNotFound(ticket_id)
        try:
            decision = decide(state.view, event)
            reply_id = apply_on_ticket(conn, state, decision, actor_type="staff", actor_id=staff_id)
        except TicketConflict:
            if isinstance(event, Claim) and state.view.status == "human":
                raise AlreadyClaimed("ticket is already assigned") from None
            raise
        detail = tickets.get_ticket(conn, ticket_id, store_id=store_id)
    log.info("ticket=%s %s by staff=%s", ticket_id, decision.ticket_action, staff_id)
    if reply_id is not None and guard is not None:
        # Committed first; without a guard the outbox sweeper sends it within a minute or two.
        with connect() as conn:
            rows = messages.claim_by_ids(conn, [reply_id])
        log.info("ticket=%s customer reply: %s", ticket_id, outbox.deliver(guard, rows))
    return _finish(cipher, detail) if detail else {}


def claim(cipher: FieldCipher, ticket_id: int, *, staff_id: int, store_id: str | None) -> dict[str, Any]:
    return _act(cipher, ticket_id, Claim(staff_id=staff_id), staff_id=staff_id, store_id=store_id)


def release(cipher: FieldCipher, ticket_id: int, *, staff_id: int, store_id: str | None) -> dict[str, Any]:
    return _act(cipher, ticket_id, Release(staff_id=staff_id), staff_id=staff_id, store_id=store_id)


def close(
    cipher: FieldCipher,
    guard: SendGuard,
    ticket_id: int,
    *,
    staff_id: int,
    store_id: str | None,
    disposition: str,
    note: str | None = None,
) -> dict[str, Any]:
    """`disposition` must be an active option (close_dispositions); `note` (already trimmed, None =
    none) is required when the option has needs_note. The option row is held FOR SHARE until the
    close commits, so an admin cannot hide or delete it halfway. The note goes to
    tickets.close_note only: not into ticket_events.meta, not into any log line."""

    def check_option(conn: psycopg.Connection) -> None:
        option = dispositions.get_for_close(conn, disposition)
        if option is None or not option["active"]:
            raise BadClose("ผลของเคสไม่อยู่ในรายการ")
        if option["needs_note"] and not note:
            raise BadClose("กรุณาระบุเหตุผล")

    return _act(
        cipher,
        ticket_id,
        Close(staff_id=staff_id, disposition=disposition, note=note or None),
        staff_id=staff_id,
        store_id=store_id,
        guard=guard,
        precheck=check_option,
    )


# ---- staff reply (through sendGuard) ---------------------------------------------------------

def send_message(guard: SendGuard, ticket_id: int, *, staff_id: int, store_id: str | None, text: str) -> dict[str, Any]:
    """Store, then push through sendGuard. A refused send is recorded (`send_status` failed),
    not raised: the staff member sees the "ส่งไม่สำเร็จ" label (STRUCTURE_UX §4).

    The customer sees the text labelled as staff, with a "คุยกับ AI" Quick Reply (STRUCTURE_UX §3);
    `text` in the database is what the staff member typed.
    """
    with connect() as conn:
        target = tickets.lock_send_target(conn, ticket_id, store_id=store_id)
        if target is None:
            raise TicketNotFound(ticket_id)
        if target.view.status != "human" or target.view.assignee_id != staff_id:
            raise TicketConflict("only the assignee of an assigned ticket can reply")
        message_id = tickets.insert_staff_message(
            conn,
            ticket_id,
            staff_id=staff_id,
            text=text,
            text_redacted=redact(text),
            line_payload=replies.staff_reply(text),
        )

    status = "failed"
    try:
        result = guard.send(
            store_id=target.store_id,
            to=target.line_user_id,
            messages=replies.staff_reply(text),
            # One key per stored message (same as the outbox): a retried push is delivered once.
            retry_key=outbox.retry_key(message_id),
        )
        if result.sent:
            status = "sent"
        else:
            log.info("staff reply ticket=%s message=%s dropped (%s)", ticket_id, message_id, result.drop_reason)
    except LineApiError as exc:
        log.warning("staff reply ticket=%s message=%s failed (LINE %s)", ticket_id, message_id, exc.status)

    with connect() as conn:
        message = tickets.set_send_status(conn, message_id, status)  # type: ignore[arg-type]
        notify_staff(conn, "ticket_message", ticket_id=ticket_id, message_id=message_id)
    _display_text(message)
    return message


def retry_message(guard: SendGuard, ticket_id: int, message_id: int, *, staff_id: int, store_id: str | None) -> dict[str, Any]:
    """Send a failed staff reply again: the same row and the same `X-Line-Retry-Key`
    (outbox.retry_key), so LINE delivers it once even if the first try did reach the customer.
    Only the assignee of the assigned ticket, only a staff message whose send failed."""
    with connect() as conn:
        target = tickets.lock_send_target(conn, ticket_id, store_id=store_id)
        if target is None:
            raise TicketNotFound(ticket_id)
        message = tickets.lock_message_of_ticket(conn, ticket_id, message_id)
        if message is None:
            raise TicketNotFound(ticket_id)
        if target.view.status != "human" or target.view.assignee_id != staff_id:
            raise TicketConflict("only the assignee of an assigned ticket can send again")
        if message["sender_type"] != "staff" or message["send_status"] != "failed":
            raise TicketConflict("only a staff message that failed can be sent again")
        payload = replies.staff_reply(message["text"])
        tickets.reopen_failed(conn, message_id, payload)
        tickets.touch_activity(conn, ticket_id)

    status = "failed"
    try:
        result = guard.send(store_id=target.store_id, to=target.line_user_id, messages=payload,
                            retry_key=outbox.retry_key(message_id))
        if result.sent:
            status = "sent"
        else:
            log.info("staff retry ticket=%s message=%s dropped (%s)", ticket_id, message_id, result.drop_reason)
    except LineApiError as exc:
        log.warning("staff retry ticket=%s message=%s failed (LINE %s)", ticket_id, message_id, exc.status)

    with connect() as conn:
        message_out = tickets.set_send_status(conn, message_id, status)  # type: ignore[arg-type]
        notify_staff(conn, "ticket_message", ticket_id=ticket_id, message_id=message_id)
    _display_text(message_out)
    return message_out


def counts(*, staff_id: int, store_id: str | None) -> dict[str, int]:
    with connect() as conn:
        return tickets.counts(conn, staff_id=staff_id, store_id=store_id)


# ---- admin: full phone -----------------------------------------------------------------------

def reveal_mobile(cipher: FieldCipher, ticket_id: int, *, actor_staff_id: int) -> str | None:
    """Admin only (checked by the API). The `phone_revealed` event commits with the decrypt;
    a blob that cannot be opened rolls the event back and answers null (never a 500 with data)."""
    with connect() as conn:
        sealed = tickets.sealed_mobile(conn, ticket_id, actor_staff_id=actor_staff_id)
        if sealed is None:
            raise TicketNotFound(ticket_id)
        if sealed.mobile_enc is None:
            return None
        try:
            phone = cipher.open(
                sealed.mobile_enc, aad=customer_aad(sealed.store_id, sealed.line_user_id, "mobile")
            )
        except DecryptError:
            conn.rollback()  # nothing was revealed: no timeline entry
            log.error("ticket=%s phone cannot be decrypted (key_version=%s)", ticket_id, sealed.key_version)
            return None
    log.info("ticket=%s mobile revealed by staff=%s", ticket_id, actor_staff_id)
    return phone
