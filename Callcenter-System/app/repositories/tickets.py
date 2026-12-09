"""Tickets, their messages and timeline; the SQL half of the state core (DESIGN §3, §4).

`app.core.handoff.decide` says what changes; this module applies that Decision. It is the only
place that writes conversations.status and tickets.status (STRUCTURE_UX §7 "เส้นแบ่งที่ห้ามข้าม").

Contract (kept from the stub this replaces):
    - `store_id` None = all stores (admin); otherwise rows of other stores are invisible
      (None returned, which the API answers as 404).
    - Return values are already shaped like API_CONTRACT.md (TicketSummary, TicketDetail,
      Message). The customer's name is decrypted by the service layer, never in SQL: summaries
      carry the private keys `_name_enc` / `_name_ref` (store code, LINE user id: the AAD parts,
      app.privacy.crypto.customer_aad), which the service pops before answering.
    - Locks are taken in one order everywhere: conversation row, then ticket row (FOR UPDATE),
      so the webhook, the worker, the sweeper and two staff acting at once serialise instead of
      deadlocking. The UPDATEs are still conditional on the state that was read ("first one
      wins"): a row that no longer matches raises TicketConflict.
    - The invariant of app/core/handoff.py holds after every apply:
          bot <=> no open ticket · waiting <=> ticket open · human <=> ticket assigned
      A closing ticket also closes its conversation (DESIGN §3 "ล้างความจำแชท").
    - Every ticket change writes a ticket_events row (append-only, STRUCTURE_UX §9.1 #7) and
      queues the Decision's staff events with notify_staff (ids only, delivered on commit).
    - Customer-facing replies (Decision.reply) are rendered and stored as outbound messages by
      the service that called apply (app/services/customer_flow.py), in the same transaction.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Any, Literal

import psycopg
from psycopg.types.json import Jsonb

from app.core.handoff import Decision, TicketConflict, View
from app.repositories import messages
from app.repositories.conversations import Conversation, lock_by_id
from app.repositories.staff_events import notify_staff

Tab = Literal["waiting", "mine", "closed"]
SendStatus = Literal["sent", "failed"]
ActorType = Literal["customer", "staff", "system"]


class NotReady(RuntimeError):
    """Kept for the Staff API error mapping (503 `not_ready`); the tables exist now (0003)."""


@dataclass(frozen=True)
class TicketPage:
    items: list[dict[str, Any]]
    next_cursor: str | None


@dataclass(frozen=True)
class SendTarget:
    ticket_id: int
    store_id: str
    line_user_id: str = field(repr=False)
    view: View


@dataclass(frozen=True)
class SealedMobile:
    mobile_enc: bytes | None = field(repr=False)  # None = no mobile captured for this customer
    key_version: int | None
    # AAD parts for app.privacy.crypto.customer_aad(store_id, line_user_id, "mobile")
    store_id: str = ""
    line_user_id: str = field(default="", repr=False)


@dataclass(frozen=True)
class State:
    """A conversation and its live ticket, both locked FOR UPDATE, as `decide` needs them."""
    conversation_id: int
    store_id: str
    customer_id: int
    ticket_id: int | None  # live ticket; for a ticket looked up by id, that ticket even if closed
    view: View


# ---- locking ---------------------------------------------------------------------------------

def _scope(store_id: str | None) -> str:
    return "(%(store)s::text IS NULL OR t.store_id = %(store)s)"


def lock_state(conn: psycopg.Connection, conversation: Conversation) -> State:
    """The live ticket of an already locked conversation, locked too."""
    ticket = conn.execute(
        """
        SELECT id, status, assignee_id FROM tickets
        WHERE conversation_id = %s AND status <> 'closed'
        FOR UPDATE
        """,
        (conversation.id,),
    ).fetchone()
    view = View(
        status=conversation.status,  # type: ignore[arg-type]
        ticket_status=ticket["status"] if ticket else None,
        assignee_id=ticket["assignee_id"] if ticket else None,
    )  # raises InvalidState if the stored pair breaks the invariant
    return State(
        conversation.id, conversation.store_id, conversation.customer_id, ticket["id"] if ticket else None, view
    )


def lock_state_by_ticket(conn: psycopg.Connection, ticket_id: int, *, store_id: str | None) -> State | None:
    head = conn.execute(
        f"SELECT t.conversation_id FROM tickets t WHERE t.id = %(id)s AND {_scope(store_id)}",
        {"id": ticket_id, "store": store_id},
    ).fetchone()
    if head is None:
        return None
    conversation = lock_by_id(conn, head["conversation_id"])
    ticket = conn.execute(
        "SELECT id, status, assignee_id FROM tickets WHERE id = %s FOR UPDATE", (ticket_id,)
    ).fetchone()
    if conversation is None or ticket is None:
        return None
    if ticket["status"] == "closed":
        # Closed ticket = its conversation is back to bot (and ended); nothing staff can do.
        view = View(status="bot")
    else:
        view = View(conversation.status, ticket["status"], ticket["assignee_id"])  # type: ignore[arg-type]
    return State(conversation.id, conversation.store_id, conversation.customer_id, ticket_id, view)


def lock_view(conn: psycopg.Connection, ticket_id: int, *, store_id: str | None) -> View | None:
    """Conversation status + ticket status/assignee for `decide`, locked FOR UPDATE.

    A closed ticket whose conversation is back to bot reads as View("bot").
    """
    state = lock_state_by_ticket(conn, ticket_id, store_id=store_id)
    return state.view if state else None


# ---- applying a Decision ---------------------------------------------------------------------

def _one(conn: psycopg.Connection, sql: str, params: dict[str, Any]) -> None:
    """A conditional UPDATE that must hit exactly one row; otherwise the state moved on."""
    if conn.execute(sql, params).rowcount != 1:
        raise TicketConflict("ticket state changed")


def add_event(
    conn: psycopg.Connection,
    ticket_id: int,
    store_id: str,
    type_: str,
    *,
    actor_type: ActorType,
    actor_id: int | None = None,
    meta: dict[str, Any] | None = None,
) -> None:
    conn.execute(
        """
        INSERT INTO ticket_events (store_id, ticket_id, type, actor_type, actor_id, meta)
        VALUES (%s, %s, %s, %s, %s, %s)
        """,
        (store_id, ticket_id, type_, actor_type, actor_id if actor_type == "staff" else None, Jsonb(meta or {})),
    )


def cancel_ai_runs(conn: psycopg.Connection, conversation_id: int) -> int:
    """Hook: mark running AI work of this conversation cancelled (ai_runs.cancelled_at) so
    sendGuard drops an answer that arrives after a handoff/claim (STRUCTURE_UX §8.2).

    TODO: ai_runs does not exist yet. The AI client (app/ai/client.py) instead re-checks the
    conversation status before storing an answer (customer_flow.store_ai_answer). Fill in with:
        UPDATE ai_runs SET cancelled_at = now()
        WHERE conversation_id = %s AND finished_at IS NULL AND cancelled_at IS NULL
    Until then sendGuard's status check still drops a late echo once staff has claimed.
    """
    return 0


def apply_state(
    conn: psycopg.Connection,
    state: State,
    decision: Decision,
    *,
    actor_type: ActorType,
    actor_id: int | None = None,
    message_id: int | None = None,
) -> int | None:
    """Apply `decision` to the locked `state`; returns the ticket id it concerns (None = no ticket).

    `message_id` = the customer message that caused it (for the `ticket_message` event).
    """
    view = state.view
    action = decision.ticket_action
    ticket_id = state.ticket_id
    p: dict[str, Any] = {
        "conv": state.conversation_id,
        "ticket": ticket_id,
        "from_status": view.status,
        "to_status": decision.status,
        "ticket_from": view.ticket_status,
        "assignee": view.assignee_id,
    }

    if action is None:
        if decision.status != view.status:
            raise TicketConflict("a decision without a ticket action cannot change status")
        if ticket_id is not None and message_id is not None and view.ticket_status is not None:
            touch_activity(conn, ticket_id)

    elif action == "open":
        _one(conn, """
            UPDATE conversations SET status = 'waiting'
            WHERE id = %(conv)s AND status = 'bot' AND closed_at IS NULL
            """, p)
        ticket_id = conn.execute(
            """
            INSERT INTO tickets (store_id, conversation_id, handoff_reason)
            VALUES (%s, %s, %s) RETURNING id
            """,
            (state.store_id, state.conversation_id, decision.handoff_reason),
        ).fetchone()["id"]
        add_event(conn, ticket_id, state.store_id, "opened", actor_type=actor_type, actor_id=actor_id,
                  meta={"handoff_reason": decision.handoff_reason})

    elif action == "assign":
        p["new_assignee"] = decision.assignee_id
        _one(conn, """
            UPDATE tickets SET status = 'assigned', assignee_id = %(new_assignee)s, assigned_at = now(),
                               last_activity_at = now()
            WHERE id = %(ticket)s AND status = 'open'
            """, p)
        _one(conn, "UPDATE conversations SET status = 'human' WHERE id = %(conv)s AND status = 'waiting'", p)
        add_event(conn, ticket_id, state.store_id, "claimed", actor_type=actor_type, actor_id=actor_id)  # type: ignore[arg-type]

    elif action == "release":
        _one(conn, """
            UPDATE tickets SET status = 'open', assignee_id = NULL, assigned_at = NULL, last_activity_at = now()
            WHERE id = %(ticket)s AND status = 'assigned' AND assignee_id = %(assignee)s
            """, p)
        _one(conn, "UPDATE conversations SET status = 'waiting' WHERE id = %(conv)s AND status = 'human'", p)
        add_event(conn, ticket_id, state.store_id, "released", actor_type=actor_type, actor_id=actor_id)  # type: ignore[arg-type]

    elif action == "close":
        p.update(
            closed_by=actor_id if actor_type == "staff" else None,
            reason=decision.close_reason,
            disposition=decision.disposition,
            note=decision.close_note,
        )
        _one(conn, """
            UPDATE tickets SET status = 'closed', closed_at = now(), closed_by = %(closed_by)s,
                               close_reason = %(reason)s, close_disposition = %(disposition)s,
                               close_note = %(note)s
            WHERE id = %(ticket)s AND status = %(ticket_from)s
              AND assignee_id IS NOT DISTINCT FROM %(assignee)s
            """, p)
        # Back to bot and end the conversation: the next message starts a fresh AI session.
        _one(conn, """
            UPDATE conversations SET status = 'bot', closed_at = now(), close_reason = 'ticket_closed'
            WHERE id = %(conv)s AND status = %(from_status)s AND closed_at IS NULL
            """, p)
        # meta: keys only; the close note stays in tickets.close_note (it may hold customer details)
        add_event(conn, ticket_id, state.store_id, "closed", actor_type=actor_type, actor_id=actor_id,  # type: ignore[arg-type]
                  meta={"reason": decision.close_reason, "disposition": decision.disposition})

    elif action == "flag_unreachable":
        _one(conn, "UPDATE tickets SET unreachable = true WHERE id = %(ticket)s AND status <> 'closed'", p)
        add_event(conn, ticket_id, state.store_id, "unreachable", actor_type=actor_type, actor_id=actor_id)  # type: ignore[arg-type]

    else:
        raise ValueError(f"unknown ticket action {action!r}")

    if decision.cancel_ai_runs:
        cancel_ai_runs(conn, state.conversation_id)

    if ticket_id is not None:
        for name in decision.notify:
            ids: dict[str, int] = {"ticket_id": ticket_id}
            if name in ("ticket_claimed", "ticket_released") and actor_id is not None:
                ids["user_id"] = actor_id
            if name == "ticket_message" and message_id is not None:
                ids["message_id"] = message_id
            notify_staff(conn, name, **ids)
    return ticket_id


def apply_decision(
    conn: psycopg.Connection,
    ticket_id: int,
    view: View,
    decision: Decision,
    *,
    actor_staff_id: int,
) -> None:
    """Apply a staff Decision (assign / release / close) to a ticket locked by lock_view."""
    state = lock_state_by_ticket(conn, ticket_id, store_id=None)  # already locked: same transaction
    if state is None or state.view != view:
        raise TicketConflict("ticket state changed")
    apply_state(conn, state, decision, actor_type="staff", actor_id=actor_staff_id)


def touch_activity(conn: psycopg.Connection, ticket_id: int) -> None:
    """ticket_timeout_minutes counts from the last customer or staff message / staff action."""
    conn.execute("UPDATE tickets SET last_activity_at = now() WHERE id = %s AND status <> 'closed'", (ticket_id,))


# ---- reads for the Staff API -----------------------------------------------------------------

_SUMMARY_SELECT = """
    SELECT t.id, t.ticket_no, t.status, t.handoff_reason, t.opened_at, t.assigned_at, t.closed_at, t.close_reason, t.close_disposition,
           t.close_note, t.store_id, s.store_name, u.id AS customer_id, u.line_user_id, u.name_enc, u.mobile_masked,
           (t.unreachable AND u.unreachable_at IS NOT NULL) AS is_unreachable,
           a.id AS assignee_id, COALESCE(a.name, a.name_th, a.ad_username) AS assignee_name,
           (t.status = 'open'
            AND t.opened_at < now() - make_interval(mins => s.unclaimed_alert_minutes)) AS overdue,
           lm.text AS lm_text, lm.message_type AS lm_type, lm.created_at AS lm_at, lm.sender_type AS lm_sender,
           lm.anonymized_at AS lm_anonymized_at,
           (SELECT count(*) FROM ticket_message x
            WHERE x.ticket_id = t.id AND x.sender_type = 'customer'
              AND x.id > COALESCE(t.read_upto_message_id, 0)) AS unread_count
    FROM tickets t
    JOIN store s ON s.store = t.store_id
    JOIN conversations c ON c.id = t.conversation_id AND c.store_id = t.store_id
    JOIN line_customer u ON u.id = c.customer_id AND u.store_id = c.store_id
    LEFT JOIN staff_users a ON a.id = t.assignee_id
    LEFT JOIN LATERAL (
        SELECT m.text, m.message_type, m.created_at, m.sender_type, m.anonymized_at FROM ticket_message m
        WHERE m.conversation_id = t.conversation_id AND m.send_status IS DISTINCT FROM 'dropped'
        ORDER BY m.id DESC LIMIT 1) lm ON true
"""


def _summary(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "ticket_no": row["ticket_no"],  # AA00001 (0018); null only past ZZ99999
        "status": row["status"],
        # API keys = column names (tickets.store_id, store.store_name, line_customer.mobile_masked)
        "store_id": row["store_id"],
        "store_name": row["store_name"],
        "customer": {"id": row["customer_id"], "name": None, "mobile_masked": row["mobile_masked"]},
        "last_message": None if row["lm_at"] is None else {
            "text": row["lm_text"],
            "message_type": row["lm_type"],
            "at": row["lm_at"],
            "sender_type": row["lm_sender"],
            "_anonymized": row["lm_anonymized_at"] is not None,  # private: the service labels it
        },
        "opened_at": row["opened_at"],
        "assignee": None if row["assignee_id"] is None else {"id": row["assignee_id"], "name": row["assignee_name"]},
        "unreachable": row["is_unreachable"],
        "unread_count": row["unread_count"],
        "overdue": row["overdue"],
        # private: the service decrypts the name (null when unknown) and drops these
        "_name_enc": bytes(row["name_enc"]) if row["name_enc"] is not None else None,
        "_name_ref": (row["store_id"], row["line_user_id"]),
    }


_ORDER: dict[str, str] = {
    "waiting": "is_unreachable DESC, t.opened_at, t.id",
    "mine": "is_unreachable DESC, t.last_activity_at DESC, t.id DESC",
    "closed": "t.closed_at DESC, t.id DESC",
}
_TAB_FILTER: dict[str, str] = {
    "waiting": "t.status = 'open'",
    "mine": "t.status = 'assigned' AND t.assignee_id = %(staff)s",
    "closed": "t.status = 'closed'",
}


def list_tickets(
    conn: psycopg.Connection,
    *,
    tab: Tab,
    staff_id: int,
    store_id: str | None,
    name_query: str | None,
    mobile_hash: bytes | None,
    ticket_no: str | None = None,
    cursor: str | None,
    limit: int,
) -> TicketPage:
    """Inbox tab. waiting = open; mine = assigned to `staff_id`; closed = newest first.

    Unreachable tickets first (STRUCTURE_UX §4). `mobile_hash` = exact phone search (DESIGN §5).
    `ticket_no` = exact ticket number search, e.g. "AA00001" (0018, unique index), still inside the tab
    and the store scope.
    `name_query`: names are encrypted (name_enc), so a name search matches nothing for now
    (DESIGN §5); it needs a decrypted index or a name hash later.
    `cursor` is an opaque offset.
    """
    if name_query:
        return TicketPage(items=[], next_cursor=None)
    try:
        offset = max(0, int(cursor)) if cursor else 0
    except ValueError:
        offset = 0
    rows = conn.execute(
        f"""
        {_SUMMARY_SELECT}
        WHERE {_TAB_FILTER[tab]} AND {_scope(store_id)}
          AND (%(mobile)s::bytea IS NULL OR u.mobile_hash = %(mobile)s)
          AND (%(ticket_no)s::text IS NULL OR t.ticket_no = %(ticket_no)s)
        ORDER BY {_ORDER[tab]}
        LIMIT %(limit)s OFFSET %(offset)s
        """,
        {"staff": staff_id, "store": store_id, "mobile": mobile_hash, "ticket_no": ticket_no,
         "limit": limit + 1, "offset": offset},
    ).fetchall()
    has_more = len(rows) > limit
    items = [_summary(r) for r in rows[:limit]]
    return TicketPage(items=items, next_cursor=str(offset + limit) if has_more else None)


def counts(conn: psycopg.Connection, *, staff_id: int, store_id: str | None) -> dict[str, int]:
    """Inbox numbers: waiting = open tickets in scope, mine = assigned to `staff_id` in scope
    (the same filters as the "รอรับ" and "ของฉัน" tabs, without paging)."""
    row = conn.execute(
        f"""
        SELECT count(*) FILTER (WHERE t.status = 'open') AS waiting,
               count(*) FILTER (WHERE t.status = 'assigned' AND t.assignee_id = %(staff)s) AS mine
        FROM tickets t
        WHERE t.status IN ('open', 'assigned') AND {_scope(store_id)}
        """,
        {"staff": staff_id, "store": store_id},
    ).fetchone()
    return {"waiting": row["waiting"], "mine": row["mine"]}


def get_ticket(conn: psycopg.Connection, ticket_id: int, *, store_id: str | None) -> dict[str, Any] | None:
    """TicketDetail, or None if missing / outside `store_id`."""
    row = conn.execute(
        f"{_SUMMARY_SELECT} WHERE t.id = %(id)s AND {_scope(store_id)}",
        {"id": ticket_id, "store": store_id},
    ).fetchone()
    if row is None:
        return None
    events = conn.execute(
        """
        SELECT e.type, e.at, e.actor_type, COALESCE(s.name, s.name_th, s.ad_username) AS actor_name
        FROM ticket_events e LEFT JOIN staff_users s ON s.id = e.actor_id
        WHERE e.ticket_id = %s ORDER BY e.id
        """,
        (ticket_id,),
    ).fetchall()
    detail = _summary(row)
    detail.update(
        handoff_reason=row["handoff_reason"],  # menu | keyword | ai_failure (tickets.handoff_reason, 0003)
        assigned_at=row["assigned_at"],
        closed_at=row["closed_at"],
        close_reason=row["close_reason"],
        disposition=row["close_disposition"],
        close_note=row["close_note"],
        events=[
            {"type": e["type"], "at": e["at"], "actor": {"type": e["actor_type"], "name": e["actor_name"]}}
            for e in events
        ],
    )
    return detail


_MESSAGE_COLUMNS = """
    m.id, m.conversation_id, m.ticket_id, m.sender_type, m.message_type, m.text, m.created_at, m.send_status,
    m.anonymized_at, m.line_message_id, m.media,
    COALESCE(s.name, s.name_th, s.ad_username) AS sender_name
"""
_MESSAGE_JOINS = """
    LEFT JOIN staff_users s ON s.id = m.sender_staff_id
"""
_MEDIA_KINDS = ("image", "video", "audio", "file", "sticker", "location")


def _media(row: dict[str, Any]) -> dict[str, Any] | None:
    """API_CONTRACT Media: how the web shows a customer's media, kept as a link only (migrations
    0016, 0017). `content_url` / `preview_url` = our streaming endpoints (LINE is asked when they
    are opened); null when the content is hosted outside LINE (never opened, DESIGN §12), for a
    location, or when there is no link. None for text and for our own messages."""
    kind = row["message_type"]
    if row["sender_type"] != "customer" or kind not in _MEDIA_KINDS:
        return None
    fields = row["media"] if isinstance(row["media"], dict) else {}
    base = f"/api/messages/{row['id']}"
    if kind == "location":
        has_link = False
    elif kind == "sticker":
        has_link = bool(fields.get("sticker_id"))
    else:
        has_link = bool(row["line_message_id"]) and fields.get("provider") != "external"
    content_url = f"{base}/content" if has_link else None
    sticker = None
    if kind == "sticker":
        sticker = {"package_id": fields.get("package_id"), "sticker_id": fields.get("sticker_id"), "image_url": content_url}
    location = None
    if kind == "location":
        loc = fields.get("location") if isinstance(fields.get("location"), dict) else {}
        location = {k: loc.get(k) for k in ("title", "address", "latitude", "longitude")}
    return {
        "kind": kind,
        "content_url": content_url,
        "preview_url": f"{base}/preview" if content_url and kind in ("image", "video") else None,
        "duration_ms": fields.get("duration_ms") if kind in ("video", "audio") else None,
        "file_name": fields.get("file_name") if kind == "file" else None,
        "file_size": fields.get("file_size") if kind == "file" else None,
        "sticker": sticker,
        "location": location,
    }


def _tickets_of(conn: psycopg.Connection, conversation_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    """Tickets of these conversations, oldest first, keyed by conversation id."""
    if not conversation_ids:
        return {}
    rows = conn.execute(
        """
        SELECT t.id, t.ticket_no, t.conversation_id, t.status, t.opened_at, t.closed_at, t.close_reason,
               t.close_disposition, t.close_note, a.id AS assignee_id, COALESCE(a.name, a.name_th, a.ad_username) AS assignee_name
        FROM tickets t LEFT JOIN staff_users a ON a.id = t.assignee_id
        WHERE t.conversation_id = ANY(%s)
        ORDER BY t.opened_at, t.id
        """,
        (conversation_ids,),
    ).fetchall()
    out: dict[int, list[dict[str, Any]]] = {}
    for r in rows:
        out.setdefault(r["conversation_id"], []).append(r)
    return out


def _messages(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Rows → API_CONTRACT Message (the service labels the text of non-text messages and of
    messages emptied by retention: the private key `_anonymized`, which it removes).

    `ticket_id` is ticket_message.ticket_id (migration 0008): the ticket that was live when the line
    was stored, including the line that opened it ("ติดต่อพนักงาน") and the one that closed it
    ("คุยกับ AI", the close notice). NULL = chat with the bot only.
    """
    items = []
    for row in rows:
        ticket_id = row["ticket_id"]
        status = row["send_status"]
        items.append({
            "id": row["id"],
            "conversation_id": row["conversation_id"],
            "ticket_id": ticket_id,
            "sender_type": row["sender_type"],
            "sender_name": row["sender_name"],
            "message_type": row["message_type"],
            "text": row["text"],
            "at": row["created_at"],
            "send_status": status if status in ("sent", "failed") else None,
            "is_ai_history": ticket_id is None,
            "media": _media(row),
            "_anonymized": row["anonymized_at"] is not None,
        })
    return items


def _conversation_infos(
    conn: psycopg.Connection, conversation_ids: list[int], by_conversation: dict[int, list[dict[str, Any]]]
) -> list[dict[str, Any]]:
    """API_CONTRACT ConversationInfo for each conversation on the page, oldest first."""
    if not conversation_ids:
        return []
    rows = conn.execute(
        "SELECT id, opened_at, closed_at, close_reason FROM conversations WHERE id = ANY(%s) ORDER BY opened_at, id",
        (conversation_ids,),
    ).fetchall()
    return [
        {
            "id": c["id"],
            "opened_at": c["opened_at"],
            "closed_at": c["closed_at"],
            "close_reason": c["close_reason"],
            "tickets": [
                {
                    "id": t["id"],
                    "ticket_no": t["ticket_no"],
                    "status": t["status"],
                    "opened_at": t["opened_at"],
                    "closed_at": t["closed_at"],
                    "close_reason": t["close_reason"],
                    "disposition": t["close_disposition"],
                    "close_note": t["close_note"],
                    "assignee": None if t["assignee_id"] is None
                    else {"id": t["assignee_id"], "name": t["assignee_name"]},
                }
                for t in by_conversation.get(c["id"], [])
            ],
        }
        for c in rows
    ]


def list_messages(
    conn: psycopg.Connection,
    ticket_id: int,
    *,
    store_id: str | None,
    before: int | None,
    limit: int,
) -> tuple[list[dict[str, Any]], bool, list[dict[str, Any]]] | None:
    """(Messages oldest first, has_more, conversations), or None if the ticket is missing / out of scope.

    The whole history of the ticket's customer (line_customer row) across every conversation:
    earlier tickets and AI chats (API_CONTRACT "Customer history"), paged backwards by message id.
    A closed ticket returns only its own messages (ticket_message.ticket_id = the ticket).
    `conversations` = ConversationInfo of each conversation on this page.
    Bot answers sendGuard dropped (kill switch, staff took over) are left out: the customer
    never saw them. Fetching marks the ticket read up to the conversation's newest message
    (tickets.read_upto_message_id; owner's decision 2026-11-05: any staff member reading counts).

    Plan: conversations_customer_idx (0004, renamed in 0014) finds the customer's conversations;
    for each one a backward scan of ticket_message_conversation_idx (conversation_id, id) reads at
    most `limit + 1` rows; the newest `limit + 1` of those is the page. Newest = (conversation id,
    message id): a customer has one live conversation at a time and messages are stored only in
    the live one, so this is the order they were stored in. The closed-ticket page reads
    ticket_message_ticket_idx (ticket_id, id) backwards.
    """
    ticket = conn.execute(
        f"""
        SELECT t.conversation_id, t.store_id, t.status, t.opened_at, t.closed_at, c.customer_id FROM tickets t
        JOIN conversations c ON c.id = t.conversation_id AND c.store_id = t.store_id
        WHERE t.id = %(id)s AND {_scope(store_id)}
        """,
        {"id": ticket_id, "store": store_id},
    ).fetchone()
    if ticket is None:
        return None
    conn.execute(
        """
        UPDATE tickets t SET read_upto_message_id = newest.id
        FROM (SELECT max(id) AS id FROM ticket_message WHERE conversation_id = %(conversation)s) newest
        WHERE t.id = %(ticket)s AND newest.id > COALESCE(t.read_upto_message_id, 0)
        """,
        {"conversation": ticket["conversation_id"], "ticket": ticket_id},
    )
    params = {
        "customer": ticket["customer_id"], "store": ticket["store_id"], "before": before, "limit": limit + 1,
        "ticket": ticket_id,
    }
    if ticket["status"] == "closed":
        # Owner's decision 2026-11-05: a closed ticket shows only its own messages, not the
        # customer's other rounds.
        rows = conn.execute(
            f"""
            SELECT {_MESSAGE_COLUMNS}
            FROM ticket_message m
            {_MESSAGE_JOINS}
            WHERE m.ticket_id = %(ticket)s AND m.send_status IS DISTINCT FROM 'dropped'
              AND (%(before)s::bigint IS NULL OR m.id < %(before)s)
            ORDER BY m.id DESC
            LIMIT %(limit)s
            """,
            params,
        ).fetchall()
    else:
        rows = conn.execute(
            f"""
            SELECT {_MESSAGE_COLUMNS}
            FROM conversations c
            CROSS JOIN LATERAL (
                SELECT * FROM ticket_message x
                WHERE x.conversation_id = c.id AND x.send_status IS DISTINCT FROM 'dropped'
                  AND (%(before)s::bigint IS NULL OR x.id < %(before)s)
                ORDER BY x.id DESC
                LIMIT %(limit)s) m
            {_MESSAGE_JOINS}
            WHERE c.customer_id = %(customer)s AND c.store_id = %(store)s
            ORDER BY c.id DESC, m.id DESC
            LIMIT %(limit)s
            """,
            params,
        ).fetchall()
    has_more = len(rows) > limit
    page = list(reversed(rows[:limit]))
    conversation_ids = sorted({r["conversation_id"] for r in page})
    by_conversation = _tickets_of(conn, conversation_ids)
    conversations = _conversation_infos(conn, conversation_ids, by_conversation)
    return _messages(page), has_more, conversations


# ---- staff reply ------------------------------------------------------------------------------

def lock_send_target(conn: psycopg.Connection, ticket_id: int, *, store_id: str | None) -> SendTarget | None:
    """Where a staff reply goes (store + LINE user) and the current view, locked FOR UPDATE."""
    state = lock_state_by_ticket(conn, ticket_id, store_id=store_id)
    if state is None:
        return None
    row = conn.execute("SELECT line_user_id FROM line_customer WHERE id = %s", (state.customer_id,)).fetchone()
    return SendTarget(ticket_id=ticket_id, store_id=state.store_id, line_user_id=row["line_user_id"], view=state.view)


def insert_staff_message(
    conn: psycopg.Connection,
    ticket_id: int,
    *,
    staff_id: int,
    text: str,
    text_redacted: str,
    line_payload: list[dict[str, Any]],
) -> int:
    """Store a staff reply before it is sent (send_status NULL = pending, claimed by the caller,
    who sends it right after commit); returns message id. Counts as ticket activity."""
    ticket = conn.execute("SELECT conversation_id, store_id FROM tickets WHERE id = %s", (ticket_id,)).fetchone()
    message_id = messages.insert_outbound(
        conn,
        store_id=ticket["store_id"],
        conversation_id=ticket["conversation_id"],
        ticket_id=ticket_id,
        sender_type="staff",
        sender_staff_id=staff_id,
        text=text,
        text_redacted=text_redacted,
        line_payload=line_payload,
        dedupe_key=f"staff:{uuid.uuid4()}",  # each send is new; the API has no idempotency key
        claim=True,
    )
    touch_activity(conn, ticket_id)
    return message_id


def record_send_failed(conn: psycopg.Connection, message_id: int) -> int | None:
    """`send_failed` event on the message's ticket (see ticket_for_message), if it has one;
    returns that ticket id so the caller can tell the web."""
    ticket_id = ticket_for_message(conn, message_id)
    if ticket_id is None:
        return None
    store_id = conn.execute("SELECT store_id FROM ticket_message WHERE id = %s", (message_id,)).fetchone()["store_id"]
    add_event(conn, ticket_id, store_id, "send_failed", actor_type="system", meta={"message_id": message_id})
    return ticket_id


def ticket_of_conversation(conn: psycopg.Connection, conversation_id: int) -> int | None:
    """Newest ticket of a conversation (live or just closed), for staff events about its chat."""
    row = conn.execute(
        "SELECT id FROM tickets WHERE conversation_id = %s ORDER BY id DESC LIMIT 1", (conversation_id,)
    ).fetchone()
    return row["id"] if row else None


def newest_ticket_of_customer(conn: psycopg.Connection, customer_id: int) -> int | None:
    """The customer's newest ticket in any conversation (for `customer_updated`), None = none yet."""
    row = conn.execute(
        """
        SELECT t.id FROM conversations c
        JOIN tickets t ON t.conversation_id = c.id AND t.store_id = c.store_id
        WHERE c.customer_id = %s
        ORDER BY t.id DESC LIMIT 1
        """,
        (customer_id,),
    ).fetchone()
    return row["id"] if row else None


def ticket_for_message(conn: psycopg.Connection, message_id: int) -> int | None:
    """The ticket a message belongs to, for staff events: ticket_message.ticket_id, else the
    conversation's newest ticket (an image sent to the AI just before the handoff shows in that
    ticket's chat). None = no ticket at all."""
    row = conn.execute(
        """
        SELECT COALESCE(m.ticket_id,
                        (SELECT max(t.id) FROM tickets t WHERE t.conversation_id = m.conversation_id)) AS id
        FROM ticket_message m WHERE m.id = %s
        """,
        (message_id,),
    ).fetchone()
    return row["id"] if row else None


def live_ticket_id(conn: psycopg.Connection, conversation_id: int) -> int | None:
    """The conversation's live ticket (open / assigned), None = none: what a new message of the
    conversation gets as ticket_message.ticket_id. Call it with the conversation row locked."""
    row = conn.execute(
        "SELECT id FROM tickets WHERE conversation_id = %s AND status <> 'closed'", (conversation_id,)
    ).fetchone()
    return row["id"] if row else None


def lock_message_of_ticket(conn: psycopg.Connection, ticket_id: int, message_id: int) -> dict[str, Any] | None:
    """One message of this ticket, locked FOR UPDATE (None = no such message on this ticket)."""
    return conn.execute(
        "SELECT id, sender_type, send_status, text FROM ticket_message WHERE id = %s AND ticket_id = %s FOR UPDATE",
        (message_id, ticket_id),
    ).fetchone()


def reopen_failed(conn: psycopg.Connection, message_id: int, line_payload: list[dict[str, Any]]) -> None:
    """A failed staff reply goes back to pending (send_status NULL) with a delivery row claimed by
    the caller, who sends it right after commit. A second retry sees NULL and is refused; if the
    caller dies before sending, the outbox sweeper sends it after the lease (same retry key)."""
    conn.execute(
        "UPDATE ticket_message SET send_status = NULL, send_error = NULL, sent_at = NULL WHERE id = %s",
        (message_id,),
    )
    conn.execute(
        """
        INSERT INTO outbound_deliveries (message_id, line_payload, claimed_at) VALUES (%s, %s, now())
        ON CONFLICT (message_id) DO UPDATE SET line_payload = EXCLUDED.line_payload, claimed_at = now()
        """,
        (message_id, Jsonb(line_payload)),
    )


def set_send_status(conn: psycopg.Connection, message_id: int, status: SendStatus) -> dict[str, Any]:
    """Record the send result; a failure also writes a `send_failed` ticket event. Returns Message."""
    settled = messages.mark_result(conn, message_id, status, None if status == "sent" else "send failed")
    if settled is not None and status == "failed":
        record_send_failed(conn, message_id)
    row = conn.execute(
        f"SELECT {_MESSAGE_COLUMNS} FROM ticket_message m {_MESSAGE_JOINS} WHERE m.id = %s", (message_id,)
    ).fetchone()
    return _messages([row])[0]


def sealed_mobile(conn: psycopg.Connection, ticket_id: int, *, actor_staff_id: int) -> SealedMobile | None:
    """The customer's encrypted mobile, and a `phone_revealed` ticket event by the actor.

    None if the ticket is missing. No event when no mobile was captured (nothing is revealed).
    The caller decrypts in the same transaction, so a failed decrypt rolls the event back.
    """
    row = conn.execute(
        """
        SELECT t.id, t.store_id, u.line_user_id, u.mobile_enc, u.key_version
        FROM tickets t
        JOIN conversations c ON c.id = t.conversation_id AND c.store_id = t.store_id
        JOIN line_customer u ON u.id = c.customer_id AND u.store_id = c.store_id
        WHERE t.id = %s
        """,
        (ticket_id,),
    ).fetchone()
    if row is None:
        return None
    if row["mobile_enc"] is not None:
        add_event(conn, ticket_id, row["store_id"], "phone_revealed", actor_type="staff", actor_id=actor_staff_id)
    return SealedMobile(
        mobile_enc=bytes(row["mobile_enc"]) if row["mobile_enc"] is not None else None,
        key_version=row["key_version"],
        store_id=row["store_id"],
        line_user_id=row["line_user_id"],
    )


# ---- sweeper (worker, every 60 s) ----------------------------------------------------------------

def overdue_unnotified(conn: psycopg.Connection, *, limit: int = 100) -> list[int]:
    """Open tickets past their store's unclaimed_alert_minutes not yet announced to the web."""
    rows = conn.execute(
        """
        SELECT t.id FROM tickets t JOIN store s ON s.store = t.store_id
        WHERE t.status = 'open' AND t.overdue_notified_at IS NULL
          AND t.opened_at < now() - make_interval(mins => s.unclaimed_alert_minutes)
        ORDER BY t.id LIMIT %s
        """,
        (limit,),
    ).fetchall()
    return [r["id"] for r in rows]


def mark_overdue(conn: psycopg.Connection, ticket_id: int) -> bool:
    """Once per ticket: `overdue` event + `ticket_overdue` to the web (the web repeats the alarm)."""
    row = conn.execute(
        """
        UPDATE tickets SET overdue_notified_at = now()
        WHERE id = %s AND status = 'open' AND overdue_notified_at IS NULL
        RETURNING store_id
        """,
        (ticket_id,),
    ).fetchone()
    if row is None:
        return False
    add_event(conn, ticket_id, row["store_id"], "overdue", actor_type="system")
    notify_staff(conn, "ticket_overdue", ticket_id=ticket_id)
    return True


def waiting_notice_due(conn: psycopg.Connection, *, limit: int = 100) -> list[dict[str, Any]]:
    """Open, reachable tickets past unclaimed_alert_minutes whose customer has not had the
    one-time "ยังรออยู่" message (STRUCTURE_UX §6.1 #5). The caller checks business hours."""
    return conn.execute(
        """
        SELECT t.id AS ticket_id, t.store_id FROM tickets t
        JOIN store s ON s.store = t.store_id
        JOIN conversations c ON c.id = t.conversation_id
        JOIN line_customer u ON u.id = c.customer_id
        WHERE t.status = 'open' AND t.waiting_notice_sent_at IS NULL
          AND NOT t.unreachable AND u.unreachable_at IS NULL
          AND t.opened_at < now() - make_interval(mins => s.unclaimed_alert_minutes)
        ORDER BY t.id LIMIT %s
        """,
        (limit,),
    ).fetchall()


def mark_waiting_notice(conn: psycopg.Connection, ticket_id: int) -> bool:
    """Claim the one-time notice for this ticket (the caller stores the message in the same tx)."""
    return conn.execute(
        """
        UPDATE tickets SET waiting_notice_sent_at = now()
        WHERE id = %s AND status = 'open' AND waiting_notice_sent_at IS NULL
        """,
        (ticket_id,),
    ).rowcount == 1


def timeout_due(conn: psycopg.Connection, *, limit: int = 100) -> list[int]:
    """Live tickets with no activity for their store's ticket_timeout_minutes."""
    rows = conn.execute(
        """
        SELECT t.id FROM tickets t JOIN store s ON s.store = t.store_id
        WHERE t.status <> 'closed'
          AND t.last_activity_at < now() - make_interval(mins => s.ticket_timeout_minutes)
        ORDER BY t.id LIMIT %s
        """,
        (limit,),
    ).fetchall()
    return [r["id"] for r in rows]


def still_timed_out(conn: psycopg.Connection, ticket_id: int) -> bool:
    """Re-check under the lock: a message may have arrived since timeout_due read the row."""
    return conn.execute(
        """
        SELECT 1 FROM tickets t JOIN store s ON s.store = t.store_id
        WHERE t.id = %s AND t.status <> 'closed'
          AND t.last_activity_at < now() - make_interval(mins => s.ticket_timeout_minutes)
        """,
        (ticket_id,),
    ).fetchone() is not None
