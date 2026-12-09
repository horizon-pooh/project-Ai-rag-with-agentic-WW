"""Customer media kept as a link only (owner's order 2026-11-23, migration 0016).

Nothing a customer sends is downloaded or stored by us. The "link" is what LINE gave us:
ticket_message.line_message_id for an image, video, audio or file, and packageId + stickerId of a
sticker (in the stored LINE event). When staff open one, GET /api/messages/{id}/content (or /preview):

    1. the message must be a customer message of the caller's store (admin: any store)
    2. image / video / audio / file → LINE content API with that store's token (the token never
       leaves the backend); sticker → LINE's sticker image server (no token)
    3. the answer is streamed to the browser chunk by chunk: never read whole, never written to
       disk, never cached by the browser (Cache-Control: no-store)

LINE keeps content only for a while and does not say how long: its 404 becomes 410 `gone` and the
web shows that LINE deleted the file. A video or audio LINE is still preparing (202) becomes 409
`processing`. Content sent from outside LINE (contentProvider "external") is never opened, by the
server or the browser (DESIGN §12): 404, and the web says it cannot be opened.

Type rules (the browser must never run what a customer sent): inline only for the image, video
and audio types listed in INLINE_TYPES; a "file" message, or any other type, goes out as
application/octet-stream with Content-Disposition: attachment. Every answer also carries
`Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`.

The sticker image address (④ line_gateway/line_api.py STICKER_BASE) is not part of LINE's documented API: if it changes or
cannot be reached, the web shows the "(สติกเกอร์)" label instead.

Logs carry message ids, kinds and outcomes only: never file names, contents or LINE user ids.

Size cap: MEDIA_MAX_BYTES per opening. LINE says the size first (Content-Length) and it is bigger
→ 413 `too_large` before anything is sent; LINE does not say it → the stream is cut once the cap
is passed (log WARNING with the message id). DEFAULT_MAX_BYTES is a chosen value, not a LINE
limit and not measured: change it in .env.

Fields kept per message (migration 0017, media_fields): only what the web needs to show it.
Never the content, never the URL of content hosted outside LINE. ⚠ A location is personal data
(PDPA): shown to the staff of that store only, never logged.

Env (optional): MEDIA_MAX_BYTES (default DEFAULT_MAX_BYTES, at least 1 MB). Files and stickers come
through ④ (ขั้น 1); the LINE addresses are ④'s settings now.
"""

from __future__ import annotations

import logging
import os
import re
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote


from app.db import connect
from app.gateway_client import GatewayClient, GatewayStickers
from app.line.client import ContentStream, LineApiError
from app.repositories import messages

log = logging.getLogger("line_chat.media")

KINDS = ("image", "video", "audio", "file", "sticker")
PREVIEW_KINDS = ("image", "video")  # LINE has .../content/preview for these only
INLINE_TYPES: dict[str, frozenset[str]] = {
    "image": frozenset({"image/jpeg", "image/png", "image/gif", "image/webp"}),
    "video": frozenset({"video/mp4"}),
    "audio": frozenset({"audio/x-m4a", "audio/m4a", "audio/mp4", "audio/aac", "audio/mpeg"}),
    "sticker": frozenset({"image/png"}),
}
DEFAULT_MAX_BYTES = 100 * 1024 * 1024  # chosen 2026-11-23: not measured, not a LINE limit
MIN_MAX_BYTES = 1024 * 1024
_DIGITS = re.compile(r"[0-9]{1,32}")
_UNSAFE_NAME = re.compile(r'[\x00-\x1f\x7f"\\/:*?<>|;]')


class MediaNotFound(LookupError):
    """No such customer media in the caller's scope (or nothing we can open): 404."""


class MediaGone(Exception):
    """LINE no longer has it: 410."""


class MediaPreparing(Exception):
    """LINE is still preparing it (202): 409, ask again later."""


class MediaUnavailable(Exception):
    """LINE could not be reached or failed (network, 429, 5xx): 502."""


class MediaTooLarge(Exception):
    """Bigger than MEDIA_MAX_BYTES: 413 (or the stream is cut when LINE gave no size)."""


class MediaConfigError(RuntimeError):
    """MEDIA_MAX_BYTES is not usable: the app refuses to start."""


def max_bytes_from_env() -> int:
    raw = os.environ.get("MEDIA_MAX_BYTES", "").strip()
    if not raw:
        return DEFAULT_MAX_BYTES
    if not raw.isdigit():
        raise MediaConfigError("MEDIA_MAX_BYTES must be a whole number of bytes")
    value = int(raw)
    if value < MIN_MAX_BYTES:
        raise MediaConfigError(f"MEDIA_MAX_BYTES must be at least {MIN_MAX_BYTES} (1 MB)")
    return value


# ---- what is kept per message (migration 0017) -------------------------------------------------

def _number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def media_fields(message: dict[str, Any]) -> dict[str, Any] | None:
    """`ticket_message.media` for a LINE message object; None for a type without media (text).
    Same rules as the back-fill in migrations/0017_ticket_message_media.sql."""
    kind = message.get("type")
    if kind not in KINDS and kind != "location":
        return None
    out: dict[str, Any] = {}
    if kind in ("image", "video", "audio"):
        provider = message.get("contentProvider")
        ptype = provider.get("type") if isinstance(provider, dict) else None
        if ptype in ("line", "external"):
            out["provider"] = ptype  # the URL of "external" content is never kept (DESIGN §12)
    if kind in ("video", "audio") and _number(message.get("duration")):
        out["duration_ms"] = message["duration"]
    if kind == "file":
        if isinstance(message.get("fileName"), str):
            out["file_name"] = message["fileName"][:255]
        if _number(message.get("fileSize")):
            out["file_size"] = message["fileSize"]
    if kind == "sticker":
        for src, key in (("packageId", "package_id"), ("stickerId", "sticker_id")):
            value = message.get(src)
            if isinstance(value, str) and _DIGITS.fullmatch(value):
                out[key] = value
        if isinstance(message.get("stickerResourceType"), str):
            out["sticker_resource_type"] = message["stickerResourceType"][:40]
        if isinstance(message.get("keywords"), list):
            out["keywords"] = [k[:50] for k in message["keywords"][:20] if isinstance(k, str)]
    if kind == "location":
        loc: dict[str, Any] = {}
        if isinstance(message.get("title"), str):
            loc["title"] = message["title"][:200]
        if isinstance(message.get("address"), str):
            loc["address"] = message["address"][:300]
        if _number(message.get("latitude")) and -90 <= message["latitude"] <= 90:
            loc["latitude"] = message["latitude"]
        if _number(message.get("longitude")) and -180 <= message["longitude"] <= 180:
            loc["longitude"] = message["longitude"]
        out["location"] = loc
    return out


def _capped(chunks: Iterator[bytes], max_bytes: int, message_id: int) -> Iterator[bytes]:
    """Pass chunks on until more than `max_bytes` went through, then stop with an error, so the
    browser sees a broken download rather than a file that looks complete."""
    sent = 0
    for chunk in chunks:
        sent += len(chunk)
        if sent > max_bytes:
            log.warning("message=%s media cut: bigger than MEDIA_MAX_BYTES (LINE gave no size)", message_id)
            raise MediaTooLarge(message_id)
        yield chunk


@dataclass
class MediaResponse:
    stream: ContentStream
    content_type: str
    disposition: str


class StickerSource(GatewayStickers):
    """Sticker images by sticker id, through ④ (ขั้น 1): ④ alone calls LINE's sticker host."""


def safe_file_name(name: str | None) -> str:
    """A file name for Content-Disposition: no path, quotes or control characters, at most 150
    characters; "file" when nothing usable is left."""
    cleaned = _UNSAFE_NAME.sub("_", (name or "").strip()).strip(". ")
    return cleaned[:150] or "file"


def _disposition(kind: str, content_type: str, file_name: str | None) -> tuple[str, str]:
    """(Content-Type, Content-Disposition) to send for this kind and LINE's content type."""
    if kind != "file" and content_type in INLINE_TYPES.get(kind, frozenset()):
        return content_type, "inline"
    name = safe_file_name(file_name)
    ascii_name = name.encode("ascii", "replace").decode("ascii").replace("?", "_")
    return "application/octet-stream", f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}"


def open_media(
    clients: dict[str, GatewayClient],
    stickers: StickerSource,
    message_id: int,
    *,
    store_id: str | None,
    preview: bool,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> MediaResponse:
    """Open one customer media for the staff web. Raises MediaNotFound / MediaGone /
    MediaPreparing / MediaUnavailable / MediaTooLarge; LINE is not called for anything out of
    scope (a location has nothing to open: not in KINDS)."""
    with connect() as conn:
        row = messages.media_source(conn, message_id, store_id=store_id)
    kind = row["message_type"] if row else None
    if row is None or kind not in KINDS or (preview and kind not in PREVIEW_KINDS):
        raise MediaNotFound(message_id)
    fields = row["media"] if isinstance(row["media"], dict) else {}
    if fields.get("provider") == "external":
        raise MediaNotFound(message_id)  # hosted outside LINE: never opened (DESIGN §12)

    try:
        if kind == "sticker":
            if not fields.get("sticker_id"):
                raise MediaNotFound(message_id)
            stream: ContentStream | None = stickers.open(fields["sticker_id"])
        else:
            client = clients.get(row["store_id"])
            if client is None or not row["line_message_id"]:
                raise MediaNotFound(message_id)  # store not active in this process / no link
            stream = client.open_content(row["line_message_id"], preview=preview)
    except ValueError:
        raise MediaNotFound(message_id) from None
    except LineApiError as exc:
        if exc.status == 404:
            log.info("message=%s media %s gone from LINE", message_id, kind)
            raise MediaGone(message_id) from None
        log.warning("message=%s media %s LINE %s", message_id, kind, exc.status or "network")
        raise MediaUnavailable(message_id) from None
    if stream is None:
        log.info("message=%s media %s still being prepared by LINE", message_id, kind)
        raise MediaPreparing(message_id)

    if stream.length is not None and stream.length > max_bytes:
        stream.close()
        log.warning("message=%s media %s bigger than MEDIA_MAX_BYTES: not sent", message_id, kind)
        raise MediaTooLarge(message_id)
    if stream.length is None:
        stream = ContentStream(stream.content_type, None, _capped(stream.chunks, max_bytes, message_id), stream.close)

    content_type, disposition = _disposition(kind, stream.content_type, fields.get("file_name"))
    log.info("message=%s media %s%s opened", message_id, kind, " preview" if preview else "")
    return MediaResponse(stream=stream, content_type=content_type, disposition=disposition)
