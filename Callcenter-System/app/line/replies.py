"""Every text the bot sends to customers, as LINE message objects (STRUCTURE_UX §3).

Keys match `Decision.reply` from app/core/handoff.py, plus the notices the worker and the
sweeper send. Texts the documents give word for word are marked "STRUCTURE_UX §3"; every
other text is a PLACEHOLDER written for the pilot and still needs the owner's wording.

No personal data goes into these texts except the branch's own phone number.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from app.line.client import MAX_TEXT

RESUME_AI = "คุยกับ AI"  # must equal the control command in app/line/commands.py
REQUEST_STAFF = "ติดต่อพนักงาน"  # same: the Rich Menu button text
# PLACEHOLDER: what the customer can ask the AI (Rich Menu button "เช็คสินค้า / ราคา")
AI_PROMPT = "พิมพ์ชื่อสินค้า รุ่น หรือรหัสสินค้า เพื่อเช็คราคาและสินค้าหน้าร้านได้เลยนะคะ"
RESTART = "เริ่มใหม่"  # placeholder button: sends a plain message, which reaches the AI as usual

WAITING_SUFFIX = "เจ้าหน้าที่จะตามมาค่ะ"  # STRUCTURE_UX §3, added to AI answers while `waiting`
STAFF_PREFIX = "เจ้าหน้าที่: "  # PLACEHOLDER label so the customer knows a person wrote it


@dataclass(frozen=True)
class ReplyContext:
    """What a reply may depend on; built by app/services/customer_flow.py."""
    branch_phone: str | None = None
    open_now: bool = True  # inside business hours (NULL business_hours = always)
    hours_text: str | None = None  # e.g. "จ.-ศ. 08:00-20:00"
    staff_online: bool = True


def quick_reply(*labels: str) -> dict[str, Any]:
    return {
        "items": [
            {"type": "action", "action": {"type": "message", "label": label[:20], "text": label}}
            for label in labels
        ]
    }


def text(body: str, *buttons: str) -> dict[str, Any]:
    message: dict[str, Any] = {"type": "text", "text": body[:MAX_TEXT]}
    if buttons:
        message["quickReply"] = quick_reply(*buttons)
    return message


def _call_branch(ctx: ReplyContext) -> str:
    return f" หรือโทรหาสาขาได้ที่ {ctx.branch_phone}" if ctx.branch_phone else ""


def _handoff_ack(ctx: ReplyContext) -> str:
    if not ctx.open_now:
        # PLACEHOLDER (STRUCTURE_UX §3 "นอกเวลา": tell the branch hours, staff answer when open)
        hours = f" (เวลาทำการ {ctx.hours_text})" if ctx.hours_text else ""
        return f"รับเรื่องแล้วค่ะ ขณะนี้อยู่นอกเวลาทำการของสาขา{hours} เจ้าหน้าที่จะตอบกลับในแชทนี้เมื่อเปิดทำการค่ะ"
    if not ctx.staff_online:
        # PLACEHOLDER (STRUCTURE_UX §6.1 #2: say honestly nobody is online, give the branch phone)
        return (
            "รับเรื่องแล้วค่ะ ขณะนี้ยังไม่มีเจ้าหน้าที่ออนไลน์ เจ้าหน้าที่จะตอบกลับในแชทนี้โดยเร็วที่สุด"
            + (f" หากเร่งด่วนโทรหาสาขาได้ที่ {ctx.branch_phone} ค่ะ" if ctx.branch_phone else "ค่ะ")
        )
    # STRUCTURE_UX §3 "ขอคุยพนักงาน (ในเวลา)"
    return "รับเรื่องแล้วค่ะ กำลังส่งต่อให้เจ้าหน้าที่ เจ้าหน้าที่จะตอบกลับในแชทนี้ค่ะ"


def render(key: str, ctx: ReplyContext) -> list[dict[str, Any]]:
    """LINE messages for a reply key. Unknown key = ValueError (a bug, not a silent skip)."""
    if key == "handoff_ack":
        return [text(_handoff_ack(ctx), RESUME_AI)]
    if key == "handoff_already_requested":
        # PLACEHOLDER
        return [text("ได้รับเรื่องไว้แล้วค่ะ เจ้าหน้าที่จะตอบกลับในแชทนี้", RESUME_AI)]
    if key == "already_with_ai":
        # PLACEHOLDER. Also the answer to the Rich Menu button "เช็คสินค้า / ราคา" (assets/richmenu)
        return [text(f"สวัสดีค่ะ ผู้ช่วย AI พร้อมช่วยแล้วค่ะ {AI_PROMPT}")]
    if key == "resumed_ai":
        # PLACEHOLDER
        return [text(f"กลับมาคุยกับผู้ช่วย AI แล้วค่ะ {AI_PROMPT}")]
    if key in ("ticket_closed", "ticket_timeout"):
        # STRUCTURE_UX §3 "ปิดเคส / ตั๋วหมดเวลา" + button "เริ่มใหม่"
        return [text("เจ้าหน้าที่ปิดเคสแล้ว กลับมาคุยกับผู้ช่วย AI", RESTART)]
    if key == "ai_unavailable":
        # PLACEHOLDER: the AI gateway gave no answer (down, timeout, busy)
        return [text(
            "ขออภัยค่ะ ตอนนี้ผู้ช่วย AI ตอบไม่ได้ชั่วคราว ลองพิมพ์ใหม่อีกครั้งในอีกสักครู่ "
            f"หรือกด \"{REQUEST_STAFF}\" เพื่อคุยกับเจ้าหน้าที่ค่ะ",
            REQUEST_STAFF,
        )]
    if key == "still_waiting":
        # PLACEHOLDER (STRUCTURE_UX §3 "รอนาน", §6.1 #5: apology, still queued, branch phone, "คุยกับ AI")
        return [text(
            "ขออภัยที่ให้รอนานค่ะ เรื่องของคุณยังอยู่ในคิว เจ้าหน้าที่จะตอบกลับในแชทนี้"
            f"{_call_branch(ctx)} หรือกด \"{RESUME_AI}\" เพื่อกลับไปคุยกับผู้ช่วย AI ระหว่างรอค่ะ",
            RESUME_AI,
        )]
    raise ValueError(f"unknown reply key {key!r}")


def plain_text(messages: list[dict[str, Any]]) -> str:
    """The text of rendered messages as stored in messages.text (staff see what was sent)."""
    return "\n".join(str(m.get("text", "")) for m in messages if m.get("type") == "text")


def staff_reply(body: str) -> list[dict[str, Any]]:
    """A staff answer: labelled as staff + Quick Reply "คุยกับ AI" (STRUCTURE_UX §3)."""
    return [text(STAFF_PREFIX + body, RESUME_AI)]


def with_waiting_suffix(body: str) -> str:
    return f"{body}\n\n{WAITING_SUFFIX}"


NON_TEXT_LABEL = {  # how a customer's non-text message shows in the staff chat (PLACEHOLDER)
    "image": "(รูปภาพ)",
    "sticker": "(สติกเกอร์)",
    "video": "(วิดีโอ)",
    "audio": "(ข้อความเสียง)",
    "file": "(ไฟล์)",
    "location": "(ตำแหน่ง)",
}


# a text message older than the retention period: its text is gone, the line stays in the timeline
ANONYMIZED_LABEL = "(ข้อความถูกลบตามอายุการเก็บข้อมูล)"


def non_text_label(message_type: str) -> str:
    return NON_TEXT_LABEL.get(message_type, f"({message_type})")
