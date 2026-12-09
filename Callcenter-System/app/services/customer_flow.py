"""The customer side of the state core: webhook control commands, worker messages, replies.

Every status change goes through `app.core.handoff.decide` and
`app.repositories.tickets.apply_state` in the caller's transaction (STRUCTURE_UX §7 #6).
Customer-facing replies are rendered from app/line/replies.py and stored as outbound
messages in that same transaction; they are sent after commit through sendGuard only
(app/services/outbox.py), never from here.

Logs carry ids and counts only: never message text, names, phones or LINE user ids.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

import psycopg

from app.ai import answer_format
from app.ai.images import ImageRef
from app.ai.prompt import HISTORY_LIMIT, build_messages
from app.core import business_hours
from app.core.handoff import CustomerMessage, CustomerResume, CustomerUnreachable, Decision, RequestStaff, decide
from app.line import product_cards, replies
from app.line.commands import control_command
from app.privacy.crypto import FieldCipher, customer_aad
from app.privacy.phone import extract_phones, mask_phone
from app.privacy.redact import redact
from app.repositories import conversations, line_customer, messages, tickets
from app.repositories.event_queue import Job
from app.repositories.store import get_settings, slug_of
from app.repositories.messages import Outbound
from app.repositories.staff_sessions import online_count
from app.repositories.tickets import State
from app.services.media import media_fields

log = logging.getLogger("line_chat.customer_flow")

ECHO_PREFIX = "[ทดสอบ] "  # echo = stand-in when AI_BASE_URL is not set (DESIGN §1 "AI")


# ---- replies -----------------------------------------------------------------------------------

def reply_context(conn: psycopg.Connection, store_id: str, *, now: datetime | None = None) -> replies.ReplyContext:
    """Store phone, business hours and whether anyone can answer now (STRUCTURE_UX §6.1 #1-2)."""
    settings = get_settings(conn, store_id)
    if settings is None:
        return replies.ReplyContext()
    try:
        hours = business_hours.parse(settings.business_hours)
    except business_hours.BadBusinessHours as exc:
        log.warning("store=%s business_hours ignored (%s): treated as always open", slug_of(store_id), exc)
        hours = None
    now = now or datetime.now(timezone.utc)
    return replies.ReplyContext(
        branch_phone=settings.phone,
        open_now=hours is None or hours.is_open(now),
        hours_text=hours.describe() if hours else None,
        staff_online=online_count(conn, store_id) > 0,
    )


def queue_reply(
    conn: psycopg.Connection,
    *,
    store_id: str,
    conversation_id: int,
    ticket_id: int | None,
    key: str,
    dedupe_key: str,
    claim: bool,
    ctx: replies.ReplyContext | None = None,
) -> int:
    """Render a reply key and store it as an outbound bot message (sent after commit).
    `ticket_id` = the ticket the reply belongs to (None = chat with the bot only)."""
    payload = replies.render(key, ctx or reply_context(conn, store_id))
    body = replies.plain_text(payload)
    return messages.insert_outbound(
        conn,
        store_id=store_id,
        conversation_id=conversation_id,
        ticket_id=ticket_id,
        sender_type="bot",
        text=body,
        text_redacted=redact(body),
        line_payload=payload,
        dedupe_key=dedupe_key,
        claim=claim,
    )


def _apply_with_reply(
    conn: psycopg.Connection,
    state: State,
    decision: Decision,
    *,
    actor_type: tickets.ActorType,
    actor_id: int | None = None,
    message_id: int | None = None,
    reply_key: str,
    claim: bool,
) -> tuple[int | None, int | None]:
    """apply_state + store Decision.reply; returns (ticket id, reply message id).

    The reply belongs to the ticket the decision concerns: the one just opened, or the one it
    acted on (a close notice stays with the ticket it closed)."""
    ticket_id = tickets.apply_state(
        conn, state, decision, actor_type=actor_type, actor_id=actor_id, message_id=message_id
    )
    reply_id = None
    if decision.reply:
        reply_id = queue_reply(
            conn,
            store_id=state.store_id,
            conversation_id=state.conversation_id,
            ticket_id=ticket_id,
            key=decision.reply,
            dedupe_key=reply_key,
            claim=claim,
        )
    return ticket_id, reply_id


def apply_on_ticket(
    conn: psycopg.Connection,
    state: State,
    decision: Decision,
    *,
    actor_type: tickets.ActorType,
    actor_id: int | None = None,
) -> int | None:
    """Staff and sweeper decisions on one ticket. The reply is claimed: the caller delivers it
    right after commit. Returns the reply message id (None = no reply)."""
    _, reply_id = _apply_with_reply(
        conn, state, decision, actor_type=actor_type, actor_id=actor_id,
        reply_key=f"reply:ticket:{state.ticket_id}:{decision.reply}", claim=True,
    )
    return reply_id


# ---- webhook (same transaction as storing the raw events) --------------------------------------

def _source_user(event: dict[str, Any]) -> str | None:
    source = event.get("source")
    user = source.get("userId") if isinstance(source, dict) else None
    return user if isinstance(user, str) and user else None


def on_webhook_event(conn: psycopg.Connection, store_id: str, raw_event_id: int, event: dict[str, Any]) -> str | None:
    """Run what must happen at once for a newly stored event; returns a label for the log count.

    follow → reachable again · unfollow → CustomerUnreachable · "ติดต่อพนักงาน" / "คุยกับ AI"
    → RequestStaff(menu) / CustomerResume through the state core (STRUCTURE_UX §8.1 step 2).
    The reply is stored unclaimed: the worker job of this same event sends it with the reply token.
    """
    line_user_id = _source_user(event)
    if line_user_id is None:
        return None
    customer_id = line_customer.upsert(conn, store_id, line_user_id)  # every customer gets a row at first contact
    kind = event.get("type")
    if kind == "follow":
        line_customer.set_reachable(conn, customer_id, True)
        return "follow"
    if kind == "unfollow":
        line_customer.set_reachable(conn, customer_id, False)
        conversations.lock_customer(conn, customer_id)
        live = conversations.lock_live(conn, customer_id)
        if live is not None:
            state = tickets.lock_state(conn, live)
            tickets.apply_state(conn, state, decide(state.view, CustomerUnreachable()), actor_type="customer")
        return "unfollow"

    command = control_command(event)
    if command is None:
        return None
    conversations.lock_customer(conn, customer_id)
    conversation = conversations.open_live(conn, store_id, customer_id)
    state = tickets.lock_state(conn, conversation)  # lock order: conversation, then ticket
    text = str(event["message"].get("text", ""))  # as typed; control_command already matched it
    message_id = messages.insert_inbound(
        conn,
        store_id=store_id,
        conversation_id=conversation.id,
        ticket_id=state.ticket_id,
        message_type="text",
        text=text,
        text_redacted=redact(text),
        dedupe_key=f"in:{raw_event_id}",
        raw_event_id=raw_event_id,
        line_message_id=event["message"].get("id"),
    )
    conversations.touch_customer_message(conn, conversation.id)
    handoff_event = RequestStaff(reason="menu") if command == "request_staff" else CustomerResume()
    decision = decide(state.view, handoff_event)
    ticket_id, _ = _apply_with_reply(
        conn, state, decision, actor_type="customer", message_id=message_id,
        reply_key=f"reply:{raw_event_id}", claim=False,
    )
    if decision.ticket_action == "open" and message_id is not None and ticket_id is not None:
        messages.set_ticket(conn, message_id, ticket_id)  # "ติดต่อพนักงาน" is the ticket's first line
    log.info("store=%s command=%s conversation=%s ticket=%s -> %s", slug_of(conversation.store_id), command,
             conversation.id, ticket_id, decision.status)
    return command


# ---- worker (one job = one customer's run of messages) -----------------------------------------

@dataclass(frozen=True)
class AiRequest:
    """An AI answer to ask for after commit, outside any transaction (the call takes seconds)."""
    store_id: str
    conversation_id: int
    status: str  # bot | waiting when asked; a different status later = the answer is not stored
    dedupe_key: str
    messages: list[dict[str, str]] = field(repr=False)
    images: list[ImageRef] = field(default_factory=list, repr=False)  # this job's images (IM)


@dataclass
class Prepared:
    """What the worker sends after commit."""
    customer_id: int | None = None  # line_customer.id (the profile name refresh after the reply)
    conversation_id: int | None = None
    status: str | None = None
    stored: int = 0  # new customer messages
    phone_captured: bool = False
    outbound: list[Outbound] = field(default_factory=list)
    ai: AiRequest | None = None  # set when the AI client is on and an answer is due


def _echo_line(message: dict[str, Any]) -> str:
    if message.get("type") == "text":
        return str(message.get("text", ""))
    return f"(ได้รับ {message.get('type', 'ข้อความ')} — ระบบทดสอบทวนได้เฉพาะข้อความตัวอักษร)"


def prepare_job(conn: psycopg.Connection, job: Job, cipher: FieldCipher, *, ai_enabled: bool = False) -> Prepared:
    """Store the customer's messages, capture the phone, decide; claim what is to be sent.
    Safe to run again for the same job (dedupe keys).

    ai_enabled=False: the echo answer is stored here. True: `Prepared.ai` carries the request;
    the worker asks the AI after commit and stores the answer with store_ai_answer."""
    out = Prepared()
    if job.event_type != "message" or job.line_user_id is None:
        return out
    customer_id = line_customer.upsert(conn, job.store_id, job.line_user_id)
    out.customer_id = customer_id
    conversations.lock_customer(conn, customer_id)
    conversation = conversations.open_live(conn, job.store_id, customer_id)
    out.conversation_id = conversation.id
    state = tickets.lock_state(conn, conversation)  # lock order: conversation, then ticket
    out.status = state.view.status

    received = False  # any customer message in this job (stickers too): staff are told, state applied
    echo_lines: list[str] = []  # the messages the AI (or echo) answers: stickers are left out
    images: list[ImageRef] = []  # IM: sent to the AI with this answer only
    phones: list[str] = []
    last_message_id: int | None = None
    for raw_id, payload in zip(job.ids, job.payloads):
        message = payload.get("message") if isinstance(payload, dict) else None
        if not isinstance(message, dict):
            continue
        if control_command(payload) is not None:
            continue  # stored and applied by the webhook in its own transaction
        mtype = str(message.get("type") or "unknown")
        text = str(message.get("text", "")) if mtype == "text" else None
        message_id = messages.insert_inbound(
            conn,
            store_id=job.store_id,
            conversation_id=conversation.id,
            ticket_id=state.ticket_id,
            message_type=mtype,
            text=text,
            text_redacted=redact(text) if text is not None else None,
            dedupe_key=f"in:{raw_id}",
            raw_event_id=raw_id,
            line_message_id=message.get("id"),
            media=media_fields(message),
        )
        if message_id is not None:
            out.stored += 1
            last_message_id = message_id
        if text:
            phones.extend(extract_phones(text))  # before redaction (DESIGN §5)
        received = True
        if mtype != "sticker":  # user's order 2026-11-27: the AI ignores stickers (no answer)
            echo_lines.append(_echo_line(message))
        if mtype == "image":  # stored now or on an earlier run of this job: either way this job's image
            provider = message.get("contentProvider")
            external = isinstance(provider, dict) and provider.get("type") == "external"
            images.append(ImageRef(event_id=raw_id, line_message_id=str(message.get("id") or ""), external=external))

    if out.stored:
        conversations.touch_customer_message(conn, conversation.id)
    if phones:
        _store_mobile(conn, cipher, customer_id, job.store_id, job.line_user_id, phones[-1])
        out.phone_captured = True

    if received:
        decision = decide(state.view, CustomerMessage())
        tickets.apply_state(conn, state, decision, actor_type="customer", message_id=last_message_id)
        ai_key = f"ai:{job.ids[0]}"
        if not echo_lines:
            pass  # only stickers: stored and staff told (waiting/human), no AI call, no echo
        elif decision.call_ai and ai_enabled:
            if not messages.exists(conn, ai_key):  # a re-run after the answer was stored: no 2nd call
                out.ai = AiRequest(
                    store_id=job.store_id,
                    conversation_id=conversation.id,
                    status=decision.status,
                    dedupe_key=ai_key,
                    messages=build_messages(messages.recent_for_ai(conn, conversation.id, limit=HISTORY_LIMIT)),
                    images=images,
                )
        elif decision.call_ai:
            body = ECHO_PREFIX + "\n".join(echo_lines)
            if decision.status == "waiting":
                body = replies.with_waiting_suffix(body)
            payload = [replies.text(body)]
            messages.insert_outbound(
                conn,
                store_id=job.store_id,
                conversation_id=conversation.id,
                ticket_id=state.ticket_id,
                sender_type="bot",
                text=body,
                text_redacted=redact(body),
                line_payload=payload,
                dedupe_key=f"echo:{job.ids[0]}",
                ai_answer=True,
            )
    out.outbound = messages.claim_for_customer(conn, customer_id)
    return out


def _last_customer_text(request: AiRequest) -> str:
    """What the customer sent this time (the last user turn: same-role turns are merged)."""
    for m in reversed(request.messages):
        if m.get("role") == "user":
            return m.get("content", "")
    return ""


def _answer_messages(answer: str, *, waiting: bool, compare_asked: bool = True) -> tuple[list[dict[str, Any]], str]:
    """LINE messages for the AI's markdown answer + the plain text staff see (and the AI reads
    back next time, redacted).

    products found → intro text + product carousel · none → the answer as plain text.
    A comparison table (TEST_CASES CT, 2026-12-01) → its card first in the carousel, and the text
    after the table (the AI's advice) as one more message. Staff still see the whole answer as text.
    Suggested questions become Quick Reply buttons on the last message (LINE shows them there only).
    A table under a product list is left out unless the customer asked to compare (CT-23..25):
    the AI adds one by itself; with no products the table is the whole answer, so it stays.
    """
    content, suggestions = answer_format.split_suggestions(answer)
    products = answer_format.parse_products(content)
    table = answer_format.parse_table(content) if compare_asked or not products else None
    plain = (answer_format.to_plain_text(content) or answer_format.to_plain_text(answer)
             or "ขออภัยค่ะ ไม่พบข้อมูลที่ตอบได้ ลองพิมพ์ใหม่อีกครั้งนะคะ")  # LINE refuses empty text
    if table:
        lead = answer_format.intro_of(content, "เปรียบเทียบสินค้าให้ค่ะ", stop_at_table=True)
    else:
        lead = answer_format.intro_of(content) if products else plain
    if waiting:
        lead = replies.with_waiting_suffix(lead)
        plain = replies.with_waiting_suffix(plain)
    payload = [replies.text(lead)]
    compare: list[tuple[str, str]] = []
    if products or table:
        cards = product_cards.carousel(products, table)
        payload.append(cards)
        if not table:  # CQ: the products the carousel kept, grouped by 3, as compare buttons
            compare = product_cards.compare_buttons(products[:len(cards["contents"]["contents"])])
    if table:
        advice = answer_format.after_table(content)
    else:  # AO: the advice after the list goes out as its own message, not on the last card
        advice = answer_format.after_products(content) if products else ""
    if advice:
        payload.append(replies.text(advice))
    buttons = product_cards.quick_reply(suggestions, compare)
    if buttons:
        payload[-1]["quickReply"] = buttons
    return payload, plain[: replies.MAX_TEXT]


def store_ai_answer(conn: psycopg.Connection, request: AiRequest, answer: str | None) -> list[Outbound]:
    """Store the AI answer (None = the AI failed: an apology) and claim it for sending.

    Not stored when the conversation changed while the AI was thinking (the customer pressed
    "ติดต่อพนักงาน", staff claimed, the ticket or session closed): the answer is stale. This
    stands in for ai_runs.cancelled_at (STRUCTURE_UX §8.2); sendGuard checks again at send time.
    """
    conversation = conversations.lock_by_id(conn, request.conversation_id)
    current = conversations.status_of(conn, request.conversation_id) if conversation else None
    if current != request.status:
        log.info("conversation=%s ai answer not stored (status %s -> %s)", request.conversation_id,
                 request.status, current)
        return []
    if answer is None:
        payload = replies.render("ai_unavailable", reply_context(conn, request.store_id))
        body = replies.plain_text(payload)
    else:
        payload, body = _answer_messages(answer, waiting=current == "waiting",
                                         compare_asked=answer_format.asks_compare(_last_customer_text(request)))
    message_id = messages.insert_outbound(
        conn,
        store_id=request.store_id,
        conversation_id=request.conversation_id,
        ticket_id=tickets.live_ticket_id(conn, request.conversation_id),
        sender_type="bot",
        text=body,
        text_redacted=redact(body),
        line_payload=payload,
        dedupe_key=request.dedupe_key,
        ai_answer=True,
        claim=True,
    )
    return messages.claim_by_ids(conn, [message_id])


def _store_mobile(
    conn: psycopg.Connection, cipher: FieldCipher, customer_id: int, store_id: str, line_user_id: str, digits: str
) -> None:
    """Latest mobile wins; masked + sealed + hash written together (DESIGN §5)."""
    line_customer.store_mobile(
        conn,
        customer_id,
        mobile_masked=mask_phone(digits),
        mobile_enc=cipher.seal(digits, aad=customer_aad(store_id, line_user_id, "mobile")),
        mobile_hash=cipher.phone_hash(digits),
        key_version=cipher.key_version,
    )
