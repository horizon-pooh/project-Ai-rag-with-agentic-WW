"""Customer images for the AI (IM, 2026-12-01): fetched from LINE through ④ when the AI is asked,
held in memory as base64, sent once, then dropped. Nothing is written to disk, the database or
the log (the owner's "เก็บแค่ลิงก์" order of 2026-11-23 stands; logs carry message ids only).

Only the images of the job being answered are sent; later turns see the "[ลูกค้าส่งรูปภาพ]" mark
in the history and the AI's own answer, LINE is not asked again (LINE deletes content after a
while anyway). An image hosted outside LINE (contentProvider "external") is never opened (DESIGN §12).

Images go in the OpenAI "image_url" data URL form, so the AI service must accept images
(a vision model); one that does not will answer from the text only.

⚠ PDPA: an image can hold a face, an ID card, a slip or an address. Text redaction cannot be done
on an image, so what is in it reaches the AI service as is. Know this before production.

Chosen values (not measured, not LINE or AI service limits): IMAGES_MAX, IMAGE_MAX_BYTES,
FETCH_BUDGET_S.
"""

from __future__ import annotations

import base64
import logging
import time
from dataclasses import dataclass

from app.gateway_client import GatewayClient
from app.line.client import LineApiError

log = logging.getLogger("line_chat.ai_images")

IMAGES_MAX = 3  # images per answer (chosen)
IMAGE_MAX_BYTES = 5 * 1024 * 1024  # bigger → LINE's preview instead (chosen)
FETCH_BUDGET_S = 20.0  # all images of one answer; the worker's lease counts it (chosen)
TYPES = frozenset({"image/jpeg", "image/png", "image/webp", "image/gif"})

MARK = "[ลูกค้าส่งรูปภาพ]"  # an image in the history (app/ai/prompt.py)
MARK_ATTACHED = "[ลูกค้าส่งรูปภาพ: ดูรูปที่แนบมา]"
MARK_UNREADABLE = "[ลูกค้าส่งรูปภาพ ซึ่งระบบอ่านไม่ได้]"


@dataclass(frozen=True)
class ImageRef:
    event_id: int  # line_raw_events.id (for the log: also there when the job runs again)
    line_message_id: str
    external: bool = False  # contentProvider "external": never opened (DESIGN §12)


class _TooLarge(Exception):
    pass


def _read(client: GatewayClient, ref: ImageRef, *, preview: bool, deadline: float) -> str | None:
    """A data URL, or None (LINE still preparing, not an image type). Raises _TooLarge,
    LineApiError, ValueError, TimeoutError."""
    stream = client.open_content(ref.line_message_id, preview=preview)
    if stream is None:
        return None
    try:
        if stream.content_type not in TYPES:
            return None
        if stream.length is not None and stream.length > IMAGE_MAX_BYTES:
            raise _TooLarge
        data = bytearray()
        for chunk in stream.chunks:
            data += chunk
            if len(data) > IMAGE_MAX_BYTES:
                raise _TooLarge
            if time.monotonic() > deadline:
                raise TimeoutError
        return f"data:{stream.content_type};base64,{base64.b64encode(bytes(data)).decode()}"
    finally:
        stream.close()


def fetch(client: GatewayClient | None, refs: list[ImageRef]) -> list[str | None]:
    """One data URL (or None = not sent) per ref, in order. Never raises."""
    deadline = time.monotonic() + FETCH_BUDGET_S
    out: list[str | None] = []
    for i, ref in enumerate(refs):
        url = None
        if ref.external:
            log.info("event=%s image for ai: external, not opened", ref.event_id)
        elif client is not None and i < IMAGES_MAX and time.monotonic() < deadline:
            outcome = "not an image"
            try:
                try:
                    url = _read(client, ref, preview=False, deadline=deadline)
                except _TooLarge:
                    outcome = "too large, preview"
                    url = _read(client, ref, preview=True, deadline=deadline)
            except _TooLarge:
                outcome = "preview too large"
            except TimeoutError:
                outcome = "fetch budget used up"
            except LineApiError as exc:
                outcome = "gone from LINE" if exc.status == 404 else f"LINE {exc.status or 'network'}"
            except ValueError:
                outcome = "bad LINE message id"
            if url is not None:
                outcome = outcome if outcome.startswith("too large") else "ok"
            log.info("event=%s image for ai: %s", ref.event_id, outcome)
        elif client is not None:
            log.info("event=%s image for ai: not sent (%s)", ref.event_id,
                     f"more than {IMAGES_MAX}" if i >= IMAGES_MAX else "fetch budget used up")
        out.append(url)
    return out


def attach(messages: list[dict[str, str]], urls: list[str | None]) -> list[dict]:
    """The chat with the images on the last customer turn. The last len(urls) image marks of that
    turn are this job's images, in order: sent → MARK_ATTACHED, not sent → MARK_UNREADABLE."""
    if not urls:
        return messages
    idx = max((i for i, m in enumerate(messages) if m.get("role") == "user"), default=None)
    if idx is None:
        return messages
    text = messages[idx]["content"]
    parts = text.split(MARK)
    marks = len(parts) - 1
    if marks == 0:
        return messages
    labels = [MARK] * marks
    for j, url in enumerate(urls[-marks:]):
        labels[marks - min(len(urls), marks) + j] = MARK_ATTACHED if url else MARK_UNREADABLE
    text = parts[0] + "".join(label + rest for label, rest in zip(labels, parts[1:]))
    images = [{"type": "image_url", "image_url": {"url": u}} for u in urls if u]
    out = list(messages)
    out[idx] = {"role": "user", "content": [{"type": "text", "text": text}] + images} if images else \
        {"role": "user", "content": text}
    return out
