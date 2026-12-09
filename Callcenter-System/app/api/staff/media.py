"""GET /api/messages/{id}/content and /preview: a customer's image, video, audio, file or sticker
for the staff chat (API_CONTRACT "Media", app/services/media.py). Media is kept as a link only: the
backend asks LINE when this is called and streams the answer through, nothing is stored
(migration 0016).

Same auth and store scope as the tickets. 404 = not a customer media in scope (also anything sent
from outside LINE: no URL from a message is ever opened, DESIGN §12); 410 `gone` = LINE no longer
has it; 409 `processing` = LINE is still preparing it; 502 `line_unavailable` = LINE could not be
reached; 413 `too_large` = bigger than MEDIA_MAX_BYTES. Logs ids only.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from app.api.staff.deps import SupportSession, csrf_guard, store_scope
from app.api.staff.errors import ApiError
from app.services import media

router = APIRouter(dependencies=[Depends(csrf_guard)])


def _stream(request: Request, session: SupportSession, message_id: int, *, preview: bool) -> StreamingResponse:
    try:
        opened = media.open_media(
            request.app.state.line_clients,
            request.app.state.sticker_source,
            message_id,
            store_id=store_scope(session),
            preview=preview,
            max_bytes=request.app.state.media_max_bytes,
        )
    except media.MediaNotFound:
        raise ApiError(404, "not_found") from None
    except media.MediaGone:
        raise ApiError(410, "gone") from None
    except media.MediaPreparing:
        raise ApiError(409, "processing", headers={"Retry-After": "5"}) from None
    except media.MediaUnavailable:
        raise ApiError(502, "line_unavailable") from None
    except media.MediaTooLarge:
        raise ApiError(413, "too_large") from None
    headers = {
        "Cache-Control": "no-store",  # the browser keeps no copy either (owner's order 2026-11-23)
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Content-Disposition": opened.disposition,
    }
    if opened.stream.length is not None:
        headers["Content-Length"] = str(opened.stream.length)
    return StreamingResponse(opened.stream.chunks, media_type=opened.content_type, headers=headers)


@router.get("/api/messages/{message_id}/content")
def get_content(request: Request, session: SupportSession, message_id: int) -> StreamingResponse:
    return _stream(request, session, message_id, preview=False)


@router.get("/api/messages/{message_id}/preview")
def get_preview(request: Request, session: SupportSession, message_id: int) -> StreamingResponse:
    return _stream(request, session, message_id, preview=True)
