"""Control commands the customer sends as plain text (menu buttons, Quick Reply or typing).

DESIGN §7: exact match after trimming spaces. The webhook handles these at once in the same
transaction as storing the event, without waiting for the worker (DESIGN §3).
"""

from __future__ import annotations

from typing import Any, Literal

Command = Literal["request_staff", "resume_ai"]

COMMANDS: dict[str, Command] = {
    "ติดต่อพนักงาน": "request_staff",  # Rich Menu / Quick Reply text
    # Same intent typed by hand (seen in testing 2026-11-05). Still exact match: a longer
    # sentence goes to the bot as a normal message.
    "คุยกับพนักงาน": "request_staff",
    "ขอคุยกับพนักงาน": "request_staff",
    "ติดต่อเจ้าหน้าที่": "request_staff",
    "คุยกับเจ้าหน้าที่": "request_staff",
    "คุยกับ AI": "resume_ai",
}


def control_command(event: dict[str, Any]) -> Command | None:
    if event.get("type") != "message":
        return None
    message = event.get("message")
    if not isinstance(message, dict) or message.get("type") != "text":
        return None
    text = " ".join(str(message.get("text", "")).split())  # trim and collapse inner spaces
    return COMMANDS.get(text)
