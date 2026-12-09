"""④ LINE Gateway HTTP API (docs/API_CONTRACT.md "④ LINE Gateway"). Run: python -m line_gateway.main

Callers: ② only, with `Authorization: Bearer <service token>` (401 none · 403 not accepted).
Takes no URL from its caller (S4): only a store ref, LINE ids (digits / U + 32 hex) and message
bodies. Errors from LINE come back as 502 {"error": "line_error", "line_status", "detail"} so ② can
decide as before (retry / drop / reply token gone → push). One log line per call: method, route
template, status, ms, X-Request-Id. Never the user id, text, file bytes or a token (G-16); uvicorn's
access log is off because it prints the full path.

Env: LINE_GATEWAY_HOST (127.0.0.1), LINE_GATEWAY_PORT (8300), LINE_GATEWAY_SECRETS_FILE (see
tokens.py; on this PC the project .env when unset), LINE_GATEWAY_RELOAD_S (60), LOG_DIR, and the
LINE addresses in line_api.py (allowlist.py).
"""

from __future__ import annotations

import logging
import os
import re
import sys
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, Path as PathParam, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from line_gateway import allowlist
from line_gateway.line_api import (
    LOADING_SECONDS, MESSAGE_ID, STICKER_ID, USER_ID, ContentStream, LineApiError, StickerSource,
    api_base, data_api_base, sticker_base,
)
from line_gateway.tokens import REF, TokenStore

ROOT = Path(__file__).resolve().parents[1]
log = logging.getLogger("line_gateway")
_RID = re.compile(r"[A-Za-z0-9._-]{1,64}")
_BY_STATUS = {400: "bad_request", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 405: "not_allowed"}
REF_PATTERN, USER_PATTERN = REF.pattern, USER_ID.pattern
DIGITS = MESSAGE_ID.pattern


class ReplyBody(BaseModel):
    reply_token: str = Field(min_length=1, max_length=512)
    messages: list[dict[str, Any]] = Field(min_length=1, max_length=5)


class PushBody(BaseModel):
    to: str = Field(min_length=1, max_length=64)  # in the body, not the URL: as before, LINE checks it
    messages: list[dict[str, Any]] = Field(min_length=1, max_length=5)
    retry_key: str | None = Field(default=None, max_length=64)


class LoadingBody(BaseModel):
    chat_id: str = Field(pattern=f"^{USER_PATTERN}$")
    seconds: int


def _error(status: int, code: str, **extra: Any) -> JSONResponse:
    return JSONResponse({"error": code, **extra}, status_code=status)


def _line_error(exc: LineApiError) -> JSONResponse:
    return _error(502, "line_error", line_status=exc.status, detail=exc.detail)


def _stream_response(stream: ContentStream) -> StreamingResponse:
    headers = {"Content-Length": str(stream.length)} if stream.length is not None else {}
    return StreamingResponse(stream.chunks, media_type=stream.content_type or "application/octet-stream", headers=headers)


def create_app(tokens: TokenStore | None = None) -> FastAPI:
    for name, url in (("LINE_API_BASE", api_base()), ("LINE_DATA_API_BASE", data_api_base()),
                      ("LINE_STICKER_BASE", sticker_base())):
        allowlist.check(name, url)  # raises NotAllowed: ④ does not start (G-06)
    store = tokens or TokenStore()
    stickers = StickerSource()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        store.start()
        try:
            yield
        finally:
            store.close()
            stickers.close()

    app = FastAPI(title="line_gateway", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.tokens = store

    @app.middleware("http")
    async def log_call(request: Request, call_next):  # type: ignore[no-untyped-def]
        t0 = time.perf_counter()
        response = await call_next(request)
        route = request.scope.get("route")
        rid = request.headers.get("x-request-id", "")
        log.info("%s %s %d %.1fms rid=%s", request.method, getattr(route, "path", "?"), response.status_code,
                 (time.perf_counter() - t0) * 1000, rid if _RID.fullmatch(rid) else "-")
        return response

    @app.exception_handler(RequestValidationError)
    async def _bad(request: Request, exc: Exception) -> Response:
        return _error(400, "bad_request")  # no field values: they could be message text or a user id

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: Exception) -> Response:
        status = getattr(exc, "status_code", 500)
        return _error(status, _BY_STATUS.get(status, "error"))

    def caller(request: Request) -> None:
        auth = request.headers.get("authorization", "")
        if not auth.lower().startswith("bearer ") or not auth[7:].strip():
            raise StarletteHTTPException(401)
        if not store.accepts(auth[7:].strip()):
            raise StarletteHTTPException(403)

    def client_for(ref: str):  # type: ignore[no-untyped-def]
        client = store.client(ref)
        if client is None:
            log.warning("ref %s: no LINE token on this gateway", ref)
        return client

    @app.get("/healthz")
    def healthz() -> dict[str, bool]:
        """For the VIP / monitoring: no LINE call, no store names (G-17)."""
        return {"ok": True}

    auth = [Depends(caller)]

    @app.post("/line/{ref}/reply", dependencies=auth, status_code=204)
    def reply(body: ReplyBody, ref: str = PathParam(pattern=f"^{REF_PATTERN}$")) -> Response:
        client = client_for(ref)
        if client is None:
            return _error(404, "unknown_channel")
        try:
            client.reply(body.reply_token, body.messages)
        except LineApiError as exc:
            return _line_error(exc)
        return Response(status_code=204)

    @app.post("/line/{ref}/push", dependencies=auth, status_code=204)
    def push(body: PushBody, ref: str = PathParam(pattern=f"^{REF_PATTERN}$")) -> Response:
        client = client_for(ref)
        if client is None:
            return _error(404, "unknown_channel")
        try:
            client.push(body.to, body.messages, retry_key=body.retry_key)
        except LineApiError as exc:
            return _line_error(exc)
        return Response(status_code=204)

    @app.post("/line/{ref}/loading", dependencies=auth, status_code=204)
    def loading(body: LoadingBody, ref: str = PathParam(pattern=f"^{REF_PATTERN}$")) -> Response:
        if body.seconds not in LOADING_SECONDS:
            return _error(400, "bad_request")
        client = client_for(ref)
        if client is None:
            return _error(404, "unknown_channel")
        try:
            client.start_loading(body.chat_id, body.seconds)
        except LineApiError as exc:
            return _line_error(exc)
        return Response(status_code=204)

    @app.get("/line/{ref}/profile/{user_id}", dependencies=auth)
    def profile(ref: str = PathParam(pattern=f"^{REF_PATTERN}$"),
                user_id: str = PathParam(pattern=f"^{USER_PATTERN}$")) -> Response:
        client = client_for(ref)
        if client is None:
            return _error(404, "unknown_channel")
        try:
            return JSONResponse({"display_name": client.get_profile(user_id)})
        except LineApiError as exc:
            return _line_error(exc)

    @app.get("/line/{ref}/content/{message_id}", dependencies=auth)
    def content(preview: bool = False, ref: str = PathParam(pattern=f"^{REF_PATTERN}$"),
                message_id: str = PathParam(pattern=f"^{DIGITS}$")) -> Response:
        client = client_for(ref)
        if client is None:
            return _error(404, "unknown_channel")
        try:
            stream = client.open_content(message_id, preview=preview)
        except LineApiError as exc:
            return _line_error(exc)
        if stream is None:
            return Response(status_code=202)  # LINE is still preparing it (a video)
        return _stream_response(stream)

    @app.get("/line/sticker/{sticker_id}", dependencies=auth)
    def sticker(sticker_id: str = PathParam(pattern=f"^{STICKER_ID.pattern}$")) -> Response:
        try:
            return _stream_response(stickers.open(sticker_id))
        except LineApiError as exc:
            return _line_error(exc)

    return app


def _setup_logging() -> None:
    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stderr)]
    log_dir = os.environ.get("LOG_DIR", "").strip()
    if log_dir:
        Path(log_dir).mkdir(parents=True, exist_ok=True)
        handlers.append(logging.FileHandler(Path(log_dir) / "line_gateway.log", encoding="utf-8"))
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s", handlers=handlers)
    logging.getLogger("httpx").setLevel(logging.WARNING)  # its lines carry the full URL (user ids)


def main() -> None:
    import uvicorn
    from dotenv import dotenv_values

    secrets = os.environ.get("LINE_GATEWAY_SECRETS_FILE", "").strip()
    if not secrets and (ROOT / ".env").exists():
        secrets = str(ROOT / ".env")  # this PC only; a server gives ④ its own file (S10)
        os.environ["LINE_GATEWAY_SECRETS_FILE"] = secrets
    if secrets and secrets != "env":
        values = dotenv_values(secrets)
        for key in ("LINE_GATEWAY_HOST", "LINE_GATEWAY_PORT", "LINE_GATEWAY_RELOAD_S", "LINE_API_BASE",
                    "LINE_DATA_API_BASE", "LINE_STICKER_BASE", "LOG_DIR"):
            if values.get(key) and key not in os.environ:
                os.environ[key] = values[key]  # only ④'s own settings: no database or PII keys
    _setup_logging()
    try:
        app = create_app()
    except allowlist.NotAllowed as exc:
        log.error("not started: %s", exc)  # G-06
        raise SystemExit(2) from None
    log.info("LINE gateway: %d OA token(s)", app.state.tokens.count())
    uvicorn.run(app, host=os.environ.get("LINE_GATEWAY_HOST", "127.0.0.1"),
                port=int(os.environ.get("LINE_GATEWAY_PORT", "8300")), access_log=False, log_level="info")


if __name__ == "__main__":
    main()
