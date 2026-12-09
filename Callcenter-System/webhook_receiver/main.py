"""① Webhook Receiver HTTP app (DESIGN §12 S1 S3 S10, ขั้น 3). Run: python -m webhook_receiver.main

    POST /webhook/{slug}   LINE's webhook, one URL per store OA (same path as before on ②)
    GET  /healthz          {"ok": true} for the VIP / monitoring (no ② call)

Order: slug known? (ask ② at once if not, R8) → read the body, refuse over 1 MB (413, before it is
read when Content-Length says so) → check X-Line-Signature on the raw bytes with that store's
channel secret (401) → pass the exact bytes to ② POST /internal/events → answer LINE what ② said
(200 / 400 / 404 / 413) or 503 when no ② took it, so LINE redelivers.

Nothing is stored and the body is never logged (S3, W-07): one line per call with method, route,
status, ms, slug, body size and X-Request-Id (taken from the caller when well-formed, else made
here, and passed to ②, S7). uvicorn's access log is off because it prints the full path.

Env: WEBHOOK_HOST (127.0.0.1), WEBHOOK_PORT (8200), WEBHOOK_SECRETS_FILE (see config.py),
WEBHOOK_WORKERS (1), WEBHOOK_RELOAD_S (60), WEBHOOK_FORWARD_TIMEOUT_S (5), LOG_DIR.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
import re
import sys
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from webhook_receiver import config
from webhook_receiver.core import Core, Directory

ROOT = Path(__file__).resolve().parents[1]
log = logging.getLogger("webhook_receiver")
MAX_BODY_BYTES = 1_000_000  # LINE sends at most 1 MB per call (DESIGN S3)
SLUG = re.compile(r"[a-z0-9-]{2,40}")  # as the store table CHECK
_RID = re.compile(r"[A-Za-z0-9._-]{1,64}")
_BY_STATUS = {400: "bad_request", 401: "bad_signature", 404: "not_found", 405: "not_allowed", 413: "too_large",
              503: "unavailable"}


def verify_signature(channel_secret: str, body: bytes, signature: str | None) -> bool:
    """HMAC-SHA256 of the raw body with the channel secret, base64 (LINE's X-Line-Signature)."""
    if not channel_secret or not signature:
        return False
    digest = base64.b64encode(hmac.new(channel_secret.encode("utf-8"), body, hashlib.sha256).digest()).decode("ascii")
    return hmac.compare_digest(digest, signature.strip())


def _error(status: int) -> JSONResponse:
    return JSONResponse({"error": _BY_STATUS.get(status, "error")}, status_code=status)


async def _read_body(request: Request) -> bytes:
    """Refused with 413 before reading when Content-Length is too big, and as soon as the bytes pass
    the limit when the size is not given (chunked) (W-02)."""
    declared = request.headers.get("content-length")
    if declared is not None:
        if not declared.isdigit():
            raise HTTPException(400)
        if int(declared) > MAX_BODY_BYTES:
            raise HTTPException(413)
    parts: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            raise HTTPException(413)
        parts.append(chunk)
    return b"".join(parts)


class CallLog:
    """One log line per call, as plain ASGI (FastAPI's @app.middleware("http") costs a task and a copy
    of every body per call: LT-01 measured ① at p50 105 ms while ② took 8 ms). Also sets the request
    id (scope state "rid") the handler passes to ②."""

    def __init__(self, app: FastAPI) -> None:
        self.app = app
        self.state = app.state

    async def __call__(self, scope, receive, send) -> None:  # type: ignore[no-untyped-def]
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        t0 = time.perf_counter()
        headers = dict(scope.get("headers") or ())
        given = headers.get(b"x-request-id", b"").decode("latin-1")
        rid = given if _RID.fullmatch(given) else uuid.uuid4().hex
        scope.setdefault("state", {})["rid"] = rid
        status = [500]

        async def send_status(message) -> None:  # type: ignore[no-untyped-def]
            if message["type"] == "http.response.start":
                status[0] = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_status)
        finally:
            route = scope.get("route")
            slug = (scope.get("path_params") or {}).get("slug", "") if route is not None else ""
            size = headers.get(b"content-length", b"-").decode("latin-1")
            log.info("%s %s %d %.1fms slug=%s bytes=%s rid=%s", scope.get("method"), getattr(route, "path", "?"), status[0],
                     (time.perf_counter() - t0) * 1000, slug if SLUG.fullmatch(slug) else "-", size if size.isdigit() else "-", rid)


def create_app(secrets_path: str | None = None) -> FastAPI:
    first = config.load(secrets_path)  # raises ConfigError: ① does not start (W-12)
    core = Core(first.core_urls, first.core_token)
    directory = Directory(core, secrets_path)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        core.open()
        await run_in_threadpool(directory.start)  # ② may be down now: ① starts anyway and asks again later
        try:
            yield
        finally:
            directory.close()
            await core.aclose()

    app = FastAPI(title="webhook_receiver", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.router.redirect_slashes = False  # "/webhook/test/" is 404, not a redirect (W-14)
    app.state.directory = directory

    @app.exception_handler(HTTPException)
    async def _http(request: Request, exc: Exception) -> Response:
        return _error(getattr(exc, "status_code", 500))

    @app.get("/healthz")
    def healthz() -> dict[str, bool]:
        return {"ok": True}

    @app.post("/webhook/{slug}")
    async def webhook(slug: str, request: Request) -> Response:
        if not SLUG.fullmatch(slug):
            return _error(404)  # never sent to ② (W-14)
        channel = directory.known(slug) or await run_in_threadpool(directory.channel, slug)  # thread only when unknown
        if channel is None:
            # No list from any ② yet (all down since ① started): 503 so LINE redelivers, not a 404 it drops.
            return _error(404 if directory.loaded else 503)
        if not channel.secret:
            log.error("store %s (ref %s): no channel secret on this receiver", channel.store, channel.ref)
            return _error(404)
        body = await _read_body(request)
        if not verify_signature(channel.secret, body, request.headers.get("x-line-signature")):
            log.warning("bad signature slug=%s rid=%s", slug, request.state.rid)
            return _error(401)
        status = await core.post_event(slug, body, request.state.rid)
        return JSONResponse({"ok": True}) if status == 200 else _error(status)

    return CallLog(app)  # type: ignore[return-value]


def _setup_logging() -> None:
    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stderr)]
    log_dir = os.environ.get("LOG_DIR", "").strip()
    if log_dir:
        Path(log_dir).mkdir(parents=True, exist_ok=True)
        handlers.append(logging.FileHandler(Path(log_dir) / "webhook_receiver.log", encoding="utf-8"))
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s", handlers=handlers)
    logging.getLogger("httpx").setLevel(logging.WARNING)


def main() -> None:
    import uvicorn
    from dotenv import dotenv_values

    path = config.secrets_file()
    if not path and (ROOT / ".env").exists():
        path = str(ROOT / ".env")  # this PC only; a server gives ① its own file (S10)
        os.environ["WEBHOOK_SECRETS_FILE"] = path
    if path and path != "env":
        values = dotenv_values(path)
        for key in ("WEBHOOK_HOST", "WEBHOOK_PORT", "WEBHOOK_WORKERS", "WEBHOOK_RELOAD_S", "WEBHOOK_FORWARD_TIMEOUT_S", "LOG_DIR"):
            if values.get(key) and key not in os.environ:
                os.environ[key] = values[key]  # only ①'s own settings
    _setup_logging()
    try:
        app = create_app()
    except config.ConfigError as exc:
        log.error("not started: %s", exc)
        raise SystemExit(2) from None
    host, port = os.environ.get("WEBHOOK_HOST", "127.0.0.1"), int(os.environ.get("WEBHOOK_PORT", "8200"))
    workers = workers_from_env()
    if workers == 1:
        uvicorn.run(app, host=host, port=port, access_log=False, log_level="info")
        return
    log.info("starting %d worker processes on one port", workers)  # each keeps its own store list
    uvicorn.run("webhook_receiver.main:worker_app", factory=True, host=host, port=port, workers=workers,
                access_log=False, log_config=None)


def workers_from_env() -> int:
    """WEBHOOK_WORKERS (default 1): processes on one port. ① is CPU-bound in Python (signature, base64,
    JSON): one process measured 187.9 webhooks/s on this PC (LT-01), so a busy server can run more."""
    raw = os.environ.get("WEBHOOK_WORKERS", "").strip()
    return min(max(int(raw), 1), 16) if raw.isdigit() else 1


def worker_app() -> FastAPI:
    """One worker process of WEBHOOK_WORKERS (uvicorn starts it fresh, so logging is set up again)."""
    _setup_logging()
    return create_app()


if __name__ == "__main__":
    main()
