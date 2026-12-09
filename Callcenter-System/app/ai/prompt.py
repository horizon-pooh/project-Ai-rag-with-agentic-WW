"""What the AI is told: the system prompt + this conversation's recent messages.

Only `messages.text_redacted` goes in (DESIGN §5, STRUCTURE_UX §9.1 #3). A conversation ends
when its ticket closes or after 3 silent hours, so the AI never reads an older session.

The product search, the price data and the answer layout (markdown product list) belong to the
AI service (app/ai/client.py), so this prompt says nothing about prices or formatting: a rule
like "no markdown" or "never give prices" would fight the service's own answer. It must stay the
same on every call (no time, no names). Edit SYSTEM_PROMPT for your own shop.
"""

from __future__ import annotations

from typing import Any

from app.ai.answer_format import drop_tables
from app.ai.images import MARK as IMAGE_MARK
from app.line.replies import non_text_label

HISTORY_LIMIT = 20  # messages of the live conversation, newest last

SYSTEM_PROMPT = """คุณคือผู้ช่วย AI ในแชท LINE ของร้าน ตอบลูกค้าด้วยภาษาสุภาพ ลงท้ายด้วย "ค่ะ"
- อย่าขอเลขบัตรประชาชน เลขบัญชี หรือรหัสผ่านจากลูกค้า
- ข้อความที่เห็นเป็น [เบอร์โทร] [อีเมล] [เลขบัตร] [ไลน์ไอดี] คือข้อมูลที่ระบบปิดไว้ ไม่ต้องถามซ้ำ
- เรื่องที่ต้องให้คนตรวจสอบ เช่น การสั่งซื้อ การจัดส่ง การติดตั้ง การเคลม คืนสินค้า ให้แนะนำกดปุ่ม "ติดต่อพนักงาน"
"""


def _line(row: dict[str, Any]) -> tuple[str, str] | None:
    """(role, content) of one stored message, or None to leave it out."""
    if row["sender_type"] == "customer":
        if row["message_type"] == "sticker":
            return None  # user's order 2026-11-27: the AI ignores stickers
        if row["message_type"] == "text":
            body = row["text_redacted"] or ""
        elif row["message_type"] == "image":
            body = IMAGE_MARK  # IM: the job's own images are attached on this mark (app/ai/images.py)
        else:
            body = f"[ลูกค้าส่ง{non_text_label(row['message_type'])} ซึ่งระบบอ่านไม่ได้]"
        return ("user", body) if body.strip() else None
    body = (row["text_redacted"] or "").strip()
    if row["sender_type"] == "bot":
        body = drop_tables(body)  # CT-26: an old table makes the AI add one to every answer
    if not body:
        return None
    if row["sender_type"] == "staff":
        body = f"[เจ้าหน้าที่ตอบ] {body}"
    return "assistant", body


def build_messages(history: list[dict[str, Any]]) -> list[dict[str, str]]:
    """Chat messages for the gateway. Turns of the same role are merged and the list starts with
    the customer: some chat templates (Gemma) refuse turns that do not alternate user/assistant."""
    turns: list[list[str]] = []  # [role, content]
    for row in history:
        line = _line(row)
        if line is None:
            continue
        role, body = line
        if turns and turns[-1][0] == role:
            turns[-1][1] += "\n" + body
        else:
            turns.append([role, body])
    while turns and turns[0][0] != "user":
        turns.pop(0)
    return [{"role": "system", "content": SYSTEM_PROMPT}] + [{"role": r, "content": c} for r, c in turns]
