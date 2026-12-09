"""GET /api/events: live events for the Staff web as Server-Sent Events (API_CONTRACT "Live events").

Each event is `event: <name>` + `data: {ids}`; a `: ping` comment every 15 s keeps proxies from
closing the idle stream and lets us notice a session that was revoked, expired or blocked.
Presence (STRUCTURE_UX §6.1 #1): connect, disconnect and each ping call staff_sessions.touch,
which writes last_seen_at at most once a minute (TOUCH_EVERY_S), so an open stream keeps the
person online with some delay, whether or not the tab is in front (no shift switch,
owner's decision 2026-11-05).

Store filter (DESIGN §8, migrations 0011, 0014): an admin gets every event; a user gets only events
whose `store_id` is their own active store (none when their store is not active); dev never gets
here (SupportSession). An event without `store_id` goes to admins only.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from app.api.staff.deps import SupportSession, csrf_guard
from app.db import connect
from app.repositories import staff_sessions
from app.services.web_notifier import WebNotifier

log = logging.getLogger("line_chat.staff_events")
router = APIRouter(dependencies=[Depends(csrf_guard)])

PING_S = 15
RETRY_MS = 5000  # browser reconnect delay after the stream ends


def _touch(token_hash: bytes) -> None:
    try:
        with connect() as conn:
            staff_sessions.touch(conn, token_hash)
    except Exception as exc:  # presence is best effort; never break the stream for it
        log.warning("last_seen_at update failed (%s)", exc.__class__.__name__)


def _still_live(token_hash: bytes) -> bool:
    try:
        with connect() as conn:
            return staff_sessions.find_live(conn, token_hash) is not None
    except Exception as exc:  # DB hiccup: keep the stream, check again at the next ping
        log.warning("session check failed (%s)", exc.__class__.__name__)
        return True


def visible(ids: dict[str, int | str], all_stores: bool, store_id: str | None) -> bool:
    return all_stores or (store_id is not None and ids.get("store_id") == store_id)


def _frame(event: str, ids: dict[str, int | str]) -> str:
    return f"event: {event}\ndata: {json.dumps(ids)}\n\n"


async def _stream(
    request: Request,
    notifier: WebNotifier,
    token_hash: bytes,
    staff_id: int,
    all_stores: bool,
    store_id: str | None,
) -> AsyncIterator[str]:
    sub = notifier.subscribe()
    loop = asyncio.get_running_loop()
    log.info("sse open staff=%s clients=%d", staff_id, notifier.client_count)
    try:
        await asyncio.to_thread(_touch, token_hash)
        yield f"retry: {RETRY_MS}\n\n"
        while True:
            try:
                item = await asyncio.wait_for(sub.queue.get(), timeout=PING_S)
            except TimeoutError:
                if await request.is_disconnected() or not await asyncio.to_thread(_still_live, token_hash):
                    return
                await asyncio.to_thread(_touch, token_hash)
                yield ": ping\n\n"
                continue
            if item is None:  # notifier asked every client to reconnect (missed events)
                return
            if visible(item[1], all_stores, store_id):
                yield _frame(*item)
    finally:
        notifier.unsubscribe(sub)
        # Not awaited: on disconnect this generator is being cancelled, and an await here would be
        # cancelled too. The executor job runs on its own.
        try:
            loop.run_in_executor(None, _touch, token_hash)
        except RuntimeError:  # loop or executor already shut down
            pass
        log.info("sse closed staff=%s", staff_id)


@router.get("/api/events")
async def events(request: Request, session: SupportSession) -> StreamingResponse:
    notifier: WebNotifier = request.app.state.web_notifier
    return StreamingResponse(
        _stream(
            request,
            notifier,
            session.token_hash,
            session.staff.id,
            all_stores=session.staff.role == "admin",
            store_id=session.store_id,
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
