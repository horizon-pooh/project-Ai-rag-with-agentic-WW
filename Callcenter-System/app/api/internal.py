"""② Core API internal port (INTERNAL_PORT, default 8100): the only way in for ① Webhook Receiver
(DESIGN §12 S1, ขั้น 3, docs/API_CONTRACT.md "Internal API").

    GET  /internal/stores   active stores {"items": [{"store", "slug", "line_channel_ref"}]}
    POST /internal/events   {"slug", "body": <raw webhook body, base64>} → store (dedupe) + commands
    GET  /healthz           database check, as on the public port

① checked X-Line-Signature before calling (② holds no channel secret any more, S10). Every call
needs `Authorization: Bearer <token>` from INTERNAL_WEBHOOK_TOKENS (comma-separated, 2 while
rotating; compared in constant time): none = 401, other = 403. Nothing else is served here, and the
public port serves no /internal (W-05d). The store is looked up in the database on every call,
so a store switched off is refused at once and a new one is taken at once (W-04).

Answers: 200 stored · 400 bad JSON / base64 / no slug · 404 unknown or inactive slug · 413 body over
1 MB · 503 database down (① then tries the other ② or answers LINE 503 so LINE redelivers;
dedupe on webhookEventId makes that safe). One log line per call: method, route, status, ms,
X-Request-Id; one more for stored events: slug and counts. Never the body, a user id or a token.
"""

from __future__ import annotations

import base64
import binascii
import hmac
import json
import logging
import os
import re
import time
from typing import Any

import psycopg
from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from app.db import PoolTimeout, connect
from app.db import ping as db_ping
from app.repositories.raw_events import insert_new_events
from app.repositories.store import active_stores
from app.services.customer_flow import on_webhook_event

log = logging.getLogger("line_chat.internal")

MAX_BODY_BYTES = 1_000_000  # LINE sends at most 1 MB (DESIGN S3); ① refuses more before this
MAX_REQUEST_BYTES = 1_400_000  # base64 of 1 MB is 1,333,336 bytes, plus the JSON around it
_RID = re.compile(r"[A-Za-z0-9._-]{1,64}")
_SLUG = re.compile(r"[a-z0-9-]{2,40}")
_BY_STATUS = {400: "bad_request", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 405: "not_allowed",
              413: "too_large", 503: "unavailable"}


def accepted_tokens(env: dict[str, str] | os._Environ = os.environ) -> tuple[str, ...]:
    return tuple(t.strip() for t in (env.get("INTERNAL_WEBHOOK_TOKENS") or "").split(",") if t.strip())


def _store(slug: str, events: list[dict[str, Any]]) -> tuple[str, int, dict[str, int]] | None:
    """(store, new events, counts of what ran at once), or None for an unknown / inactive slug. Only
    events stored now are acted on, so a redelivery never runs a command twice. Any failure rolls the
    whole batch back."""
    handled: dict[str, int] = {}
    with connect() as conn:
        row = conn.execute("SELECT store FROM store WHERE active AND slug = %s", (slug,)).fetchone()
        if row is None:
            return None
        store_id = row["store"]
        new = insert_new_events(conn, store_id, events)
        for raw_id, event in new:
            label = on_webhook_event(conn, store_id, raw_id, event)
            if label:
                handled[label] = handled.get(label, 0) + 1
    return store_id, len(new), handled


def _stores() -> list[dict[str, str]]:
    with connect() as conn:
        return [{"store": s.store, "slug": s.slug, "line_channel_ref": s.line_channel_ref} for s in active_stores(conn)]


async def _read_limited(request: Request, limit: int) -> bytes:
    declared = request.headers.get("content-length")
    if declared is not None:
        if not declared.isdigit():
            raise HTTPException(400)
        if int(declared) > limit:
            raise HTTPException(413)
    parts: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise HTTPException(413)
        parts.append(chunk)
    return b"".join(parts)


def _error(status: int) -> JSONResponse:
    return JSONResponse({"error": _BY_STATUS.get(status, "error")}, status_code=status)


def create_internal_app(tokens: tuple[str, ...] | None = None) -> FastAPI:
    """Runs in the same process as the public app (app.main.main): it uses the pool that app opens,
    so its own lifespan is off. A call before the pool is open gets 503."""
    accept = accepted_tokens() if tokens is None else tokens
    if not accept:
        log.error("INTERNAL_WEBHOOK_TOKENS is empty: every call from ① gets 403")
    app = FastAPI(title="line_chat_v2 internal", docs_url=None, redoc_url=None, openapi_url=None)
    app.router.redirect_slashes = False  # "/webhook/test/" is 404, not a redirect (W-14)

    @app.middleware("http")
    async def log_call(request: Request, call_next):  # type: ignore[no-untyped-def]
        t0 = time.perf_counter()
        response = await call_next(request)
        route = request.scope.get("route")
        rid = request.headers.get("x-request-id", "")
        log.info("%s %s %d %.1fms rid=%s", request.method, getattr(route, "path", "?"), response.status_code,
                 (time.perf_counter() - t0) * 1000, rid if _RID.fullmatch(rid) else "-")
        return response

    @app.exception_handler(HTTPException)
    async def _http(request: Request, exc: Exception) -> Response:
        return _error(getattr(exc, "status_code", 500))

    @app.exception_handler(RequestValidationError)
    async def _bad(request: Request, exc: Exception) -> Response:
        return _error(400)

    def caller(request: Request) -> None:
        auth = request.headers.get("authorization", "")
        if not auth.lower().startswith("bearer ") or not auth[7:].strip():
            raise HTTPException(401)
        given = auth[7:].strip().encode()
        ok = False
        for t in accept:  # constant time per value; every value is compared
            ok |= hmac.compare_digest(t.encode(), given)
        if not ok:
            raise HTTPException(403)

    auth = [Depends(caller)]

    @app.get("/healthz")
    def healthz() -> JSONResponse:
        if db_ping():
            return JSONResponse({"ok": True, "db": "ok"})
        return JSONResponse({"ok": False, "db": "down"}, status_code=503)

    @app.get("/internal/stores", dependencies=auth)
    async def stores() -> JSONResponse:
        try:
            items = await run_in_threadpool(_stores)
        except (psycopg.Error, PoolTimeout, RuntimeError) as exc:
            log.error("stores: database unavailable (%s)", type(exc).__name__)
            return _error(503)
        return JSONResponse({"items": items})

    @app.post("/internal/events", dependencies=auth)
    async def events(request: Request) -> JSONResponse:
        raw = await _read_limited(request, MAX_REQUEST_BYTES)
        try:
            data = json.loads(raw)
        except ValueError:
            return _error(400)
        slug = data.get("slug") if isinstance(data, dict) else None
        b64 = data.get("body") if isinstance(data, dict) else None
        if not isinstance(slug, str) or not _SLUG.fullmatch(slug) or not isinstance(b64, str):
            return _error(400)
        try:
            body = base64.b64decode(b64, validate=True)
        except (binascii.Error, ValueError):
            return _error(400)
        if len(body) > MAX_BODY_BYTES:
            return _error(413)
        try:
            webhook = json.loads(body)
        except ValueError:
            return _error(400)
        found = webhook.get("events") if isinstance(webhook, dict) else None
        if not isinstance(found, list):
            return _error(400)
        batch = [e for e in found if isinstance(e, dict)]
        try:
            result = await run_in_threadpool(_store, slug, batch)
        except (psycopg.Error, PoolTimeout, RuntimeError) as exc:
            log.error("events: database unavailable (%s): ① answers LINE 503", type(exc).__name__)
            return _error(503)
        if result is None:
            return _error(404)
        _, new, handled = result
        # Ids and counts only: never message text, names or user ids in logs (STRUCTURE_UX §9.1 #9).
        log.info("webhook store=%s events=%d new=%d handled=%s", slug, len(batch), new, handled or "-")
        return JSONResponse({"ok": True, "new": new})

    return app
