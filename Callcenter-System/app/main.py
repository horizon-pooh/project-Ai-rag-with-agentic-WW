"""② Core API: Staff API only, and on a second port the internal API for ① Webhook Receiver
(app/api/internal.py). Run from the project root:

    python -m app.main      # APP_HOST / APP_PORT (default 127.0.0.1:8001) · INTERNAL_HOST / INTERNAL_PORT (8100)

Since ขั้น 3 (2026-11-27) LINE webhooks arrive at ① (python -m webhook_receiver.main), which checks
the signature and passes the body to POST /internal/events here; ② has no /webhook and holds no
channel secret (S10). The public port serves no /internal, the internal port nothing else (W-05d).

Since ขั้น 5 (2026-12-01) the staff web is ⑤ (python -m frontend.main), which forwards /api here;
② serves no web page or file (F-08).

Start-up loads every active store once (its LINE calls go through ④), the PII field cipher (DESIGN §5: fails fast without the keys), the AD
login config (fails fast on missing LDAP env), and starts the
WebNotifier thread (LISTEN staff_events → SSE). A new store or a rotated token needs a
restart in the pilot.
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.responses import JSONResponse

from app.api.staff import errors as staff_errors
from app.api.staff import routers as staff_routers
from app.api.staff.config import StaffApiConfig
from app.api.staff.errors import ApiError
from app.api.internal import create_internal_app
from app.auth.ldap import load_ldap_config
from app.auth.throttle import DbLoginThrottle
from app.db import close_pool, connect, open_pool
from app.db import ping as db_ping
from app.gateway_client import GatewayClient, check_config as check_gateway, close_shared as close_gateway
from app.privacy.crypto import load_cipher
from app.repositories.store import active_stores
from app.services.media import StickerSource
from app.services.media import max_bytes_from_env as media_max_bytes_from_env
from app.services.secrets import EnvSecretProvider, SecretProvider
from app.services.send_guard import SendGuard
from app.services.web_notifier import WebNotifier

ROOT = Path(__file__).resolve().parents[1]
log = logging.getLogger("line_chat")


def load_stores() -> dict[str, GatewayClient]:
    """LINE (through ④) by store code: staff replies go out via sendGuard. No channel secret: ① checks
    webhook signatures (ขั้น 3, W-10)."""
    with connect() as conn:
        stores = active_stores(conn)
    return {s.store: GatewayClient(s.line_channel_ref) for s in stores}  # ④ holds the access token


class ApiNoStore:
    """Every answer under /api/ (errors included) gets `Cache-Control: no-store`: the staff web keeps
    no copy of customer data (owner 2026-11-26, F-10). Plain ASGI, so the SSE stream is untouched."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            await self.app(scope, receive, send)
            return

        async def send_no_store(message) -> None:
            if message["type"] == "http.response.start":
                headers = [(k, v) for k, v in message.get("headers", []) if k.lower() != b"cache-control"]
                message = {**message, "headers": [*headers, (b"cache-control", b"no-store")]}
            await send(message)

        await self.app(scope, receive, send_no_store)


def create_app(provider: SecretProvider | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        open_pool("line_chat_app")  # raises DatabaseConfigError on a bad DB_POOL_* value
        try:
            async with _app_parts(app):
                yield
        finally:
            close_pool()

    @asynccontextmanager
    async def _app_parts(app: FastAPI) -> AsyncIterator[None]:
        ldap_config = load_ldap_config()  # raises LdapConfigError
        staff_config = StaffApiConfig.from_env(ldap_config)  # raises StaffConfigError
        app.state.ldap_config = ldap_config
        app.state.staff_config = staff_config
        app.state.login_throttle = DbLoginThrottle(  # PostgreSQL: shared by every machine (0019)
            max_failures=staff_config.login_max_failures, window_seconds=staff_config.login_window_minutes * 60
        )
        check_gateway()  # raises GatewayConfigError without LINE_GATEWAY_TOKEN
        secrets = provider or EnvSecretProvider()
        app.state.cipher = load_cipher(secrets)  # raises MissingSecret / KeyConfigError
        app.state.media_max_bytes = media_max_bytes_from_env()  # raises MediaConfigError
        clients = load_stores()
        app.state.send_guard = SendGuard(clients)
        app.state.line_clients = clients  # customer media is read through these (app/services/media.py)
        sticker_source = StickerSource()
        app.state.sticker_source = sticker_source
        log.info("loaded %d active store(s): %s", len(clients), ", ".join(clients))
        notifier = WebNotifier()
        notifier.start()
        app.state.web_notifier = notifier
        try:
            yield
        finally:
            notifier.stop()
            for client in clients.values():
                client.close()
            sticker_source.close()
            close_gateway()

    app = FastAPI(title="line_chat_v2", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.add_middleware(ApiNoStore)
    staff_errors.install(app)
    for router in staff_routers:
        app.include_router(router)

    @app.get("/healthz")
    def healthz() -> JSONResponse:
        """200 {"ok": true, "db": "ok"} · 503 {"ok": false, "db": "down"} when PostgreSQL does not
        answer within ~2 s (H-01). The VIP / monitoring polls this; nothing else is in the body."""
        if db_ping():
            return JSONResponse({"ok": True, "db": "ok"})
        return JSONResponse({"ok": False, "db": "down"}, status_code=503)

    @app.api_route("/webhook/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    @app.api_route("/internal/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def not_here(rest: str) -> JSONResponse:
        """/webhook is ①'s (W-06); /internal is on the internal port only (W-05d, F-01)."""
        return JSONResponse({"error": "not_found"}, status_code=404)

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def api_not_found(rest: str) -> None:
        raise ApiError(404, "not_found")

    return app


def main() -> None:
    import uvicorn

    from app.logging_setup import setup_logging

    load_dotenv(ROOT / ".env")
    log_file = setup_logging("app", "%(asctime)s %(levelname)s %(name)s %(message)s")
    if log_file:
        log.info("logging to %s", log_file)
    public = uvicorn.Server(uvicorn.Config(
        create_app(),
        host=os.environ.get("APP_HOST", "127.0.0.1"),
        port=int(os.environ.get("APP_PORT", "8001")),
        access_log=False,  # our own log lines carry ids/counts only
        log_config=None,  # uvicorn's own lines go through the root logger too: console + data/logs/app.log
        # SSE streams never end by themselves; without this, Ctrl+C waits for every open browser.
        timeout_graceful_shutdown=5,
    ))
    internal = uvicorn.Server(uvicorn.Config(
        create_internal_app(),
        host=os.environ.get("INTERNAL_HOST", "127.0.0.1"),
        port=int(os.environ.get("INTERNAL_PORT", "8100")),
        lifespan="off",  # uses the pool the public app opens
        access_log=False,
        log_config=None,
        timeout_graceful_shutdown=5,
    ))
    if not asyncio.run(_serve_both(public, internal)):
        raise SystemExit(3)  # as uvicorn.run does when the app does not start


async def _serve_both(public, internal) -> bool:  # type: ignore[no-untyped-def]
    """The public app first (its lifespan opens the pool and fails fast on bad config), then the
    internal port. Ctrl+C reaches both: uvicorn passes a caught signal on to the server before it."""
    task = asyncio.create_task(public.serve())
    while not public.started and not task.done():
        await asyncio.sleep(0.05)
    if task.done():
        return False
    log.info("internal API for ① on %s:%d", internal.config.host, internal.config.port)
    try:
        await internal.serve()
    finally:
        public.should_exit = True
        await task
    return bool(internal.started)


if __name__ == "__main__":
    main()
