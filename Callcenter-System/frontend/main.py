"""⑤ Call Center Web (DESIGN §12, ขั้น 5). Run: python -m frontend.main

    GET  /healthz      {"ok": true} for the VIP / monitoring (no ② call)
    *    /api/...      forwarded to ② Core API at CORE_API_URL (owner's choice F-D1 ก, 2026-12-01)
    GET  /...          the built web (web/dist): files, else index.html for the web's own routes

Path: staff → Call Center Web → (reverse proxy) → Api
core. The browser talks to this one address only, so the SameSite=Strict session cookie and the
X-Requested-With CSRF header work as before, with no CORS. Without CORE_API_URL, /api is 404 here
(for a server where the gateway sends /api to ② itself).

⑤ keeps nothing (owner 2026-11-26): no database, no secrets, no copy of any answer. It never imports
app.* (F-23). Forwarding: the exact path and query, the body (up to 2 MB), every header but the
hop-by-hop ones; answers stream back unbuffered (SSE /api/events), Cache-Control: no-store from ②
untouched (F-10); a redirect from ② is never followed or passed on (502, F-25). /internal and
/webhook are never forwarded (F-21), nor a path with "." / ".." segments (F-22).

Log: one line per call with method, route kind, status, ms and X-Request-Id (taken from the caller
when well-formed, else made here, and passed to ②). Never a full path, query, cookie or body (F-26).

Env: FRONTEND_HOST (127.0.0.1), FRONTEND_PORT (8500), CORE_API_URL (e.g. http://127.0.0.1:8001),
WEB_DIST (web/dist), FRONTEND_API_TIMEOUT_S (60; the event stream has no read limit), LOG_DIR.
On this PC the values come from .env (only these keys are read from it).
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import logging
import os
import re
import sys
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from starlette.responses import FileResponse, JSONResponse, Response

ROOT = Path(__file__).resolve().parents[1]
log = logging.getLogger("frontend")

MAX_BODY_BYTES = 2_000_000  # staff requests are small JSON; ② has its own limits
_RID = re.compile(r"[A-Za-z0-9._-]{1,64}")
_NOT_SPA = ("api", "internal", "webhook")  # never the web's index.html (F-21)
_HOP = frozenset({b"connection", b"keep-alive", b"proxy-authenticate", b"proxy-authorization", b"te", b"trailer",
                  b"trailers", b"transfer-encoding", b"upgrade", b"host", b"content-length"})
_DROP_UP = _HOP | {b"forwarded", b"x-forwarded-for", b"x-forwarded-proto", b"x-forwarded-host", b"x-request-id"}
_DROP_DOWN = (_HOP - {b"content-length"}) | {b"date", b"server"}
_SAFE_HEADERS = ((b"x-content-type-options", b"nosniff"), (b"x-frame-options", b"DENY"),
                 (b"referrer-policy", b"no-referrer"))


class ConfigError(Exception):
    pass


def core_url(raw: str | None) -> str | None:
    """CORE_API_URL: bare http(s)://host[:port] (F-25). Empty = no forwarding."""
    value = (raw or "").strip().rstrip("/")
    if not value:
        return None
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password \
            or parts.path or parts.query or parts.fragment:
        raise ConfigError("CORE_API_URL must be http(s)://host:port with nothing after it")
    try:
        parts.port
    except ValueError:
        raise ConfigError("CORE_API_URL has a bad port") from None
    return value


def api_timeout_s() -> float:
    raw = os.environ.get("FRONTEND_API_TIMEOUT_S", "").strip()
    return min(max(float(raw), 1.0), 600.0) if raw else 60.0


def _safe_segments(path: str) -> bool:
    """No "." / ".." segment, backslash or control character anywhere in the decoded path (F-22)."""
    if "\\" in path or any(ord(ch) < 32 or ord(ch) == 127 for ch in path):
        return False
    return all(seg not in (".", "..") for seg in path.split("/"))


def _json(status: int, error: str, message: str | None = None) -> JSONResponse:
    body = {"error": error} if message is None else {"error": error, "message": message}
    return JSONResponse(body, status_code=status, headers={"cache-control": "no-store"})


class _Index:
    """index.html plus a CSP that allows exactly its inline <script>/<style> blocks (by hash), read
    again when the file changes (a new build while ⑤ runs, F-05)."""

    _INLINE = re.compile(r"<(script|style)(\s[^>]*)?>(.*?)</\1>", re.S | re.I)

    def __init__(self, path: Path) -> None:
        self.path = path
        self._key: tuple[int, int] | None = None
        self.csp = ""

    def refresh(self) -> bool:
        try:
            st = self.path.stat()
        except OSError:
            return False
        key = (st.st_mtime_ns, st.st_size)
        if key != self._key:
            text = self.path.read_text(encoding="utf-8")
            scripts, styles = [], []
            for tag, attrs, body in self._INLINE.findall(text):
                if tag.lower() == "script" and "src=" in (attrs or "").lower():
                    continue
                digest = base64.b64encode(hashlib.sha256(body.encode("utf-8")).digest()).decode("ascii")
                (scripts if tag.lower() == "script" else styles).append(f"'sha256-{digest}'")
            self.csp = "; ".join([
                "default-src 'self'",
                "script-src 'self' " + " ".join(scripts),
                "style-src 'self' " + " ".join(styles),
                "img-src 'self' data: blob:",
                "font-src 'self' data:",
                "connect-src 'self'",
                "object-src 'none'",
                "base-uri 'self'",
                "form-action 'self'",
                "frame-ancestors 'none'",
            ])
            self._key = key
        return True


class Frontend:
    """The whole of ⑤ as one plain ASGI app (no framework routing: nothing here may be redirected
    or normalised behind our back)."""

    def __init__(self, dist: Path, core: str | None, timeout_s: float | None = None) -> None:
        self.root = dist.resolve()
        self.index = _Index(self.root / "index.html")
        self.core = core
        t = api_timeout_s() if timeout_s is None else timeout_s
        self._timeout = httpx.Timeout(t, connect=2.0, pool=5.0)
        self._stream_timeout = httpx.Timeout(None, connect=2.0, pool=5.0)
        self._client: httpx.AsyncClient | None = None

    # ---- ASGI ---------------------------------------------------------------------------------
    async def __call__(self, scope, receive, send) -> None:  # type: ignore[no-untyped-def]
        if scope["type"] == "lifespan":
            await self._lifespan(receive, send)
            return
        if scope["type"] != "http":
            return
        t0 = time.perf_counter()
        given = dict(scope.get("headers") or ()).get(b"x-request-id", b"").decode("latin-1")
        rid = given if _RID.fullmatch(given) else uuid.uuid4().hex
        status = [500]
        kind = ["-"]

        async def send_logged(message) -> None:  # type: ignore[no-untyped-def]
            if message["type"] == "http.response.start":
                status[0] = message["status"]
                have = {k.lower() for k, _ in message.get("headers", [])}
                extra = [(k, v) for k, v in _SAFE_HEADERS if k not in have]
                message = {**message, "headers": [*message.get("headers", []), *extra]}
            await send(message)

        try:
            path = scope["path"]
            if path == "/healthz":
                kind[0] = "/healthz"
                await JSONResponse({"ok": True})(scope, receive, send_logged)
            elif path == "/api" or path.startswith("/api/"):
                kind[0] = "/api"
                await self._api(scope, receive, send_logged, rid)
            else:
                kind[0] = "web"
                await self._web(scope, receive, send_logged)
        finally:
            log.info("%s %s %d %.1fms rid=%s", scope.get("method"), kind[0], status[0],
                     (time.perf_counter() - t0) * 1000, rid)

    async def _lifespan(self, receive, send) -> None:  # type: ignore[no-untyped-def]
        while True:
            message = await receive()
            if message["type"] == "lifespan.startup":
                self._client = httpx.AsyncClient(follow_redirects=False, trust_env=False, timeout=self._timeout,
                                                 limits=httpx.Limits(max_connections=256, max_keepalive_connections=64))
                await send({"type": "lifespan.startup.complete"})
            elif message["type"] == "lifespan.shutdown":
                if self._client is not None:
                    await self._client.aclose()
                await send({"type": "lifespan.shutdown.complete"})
                return

    # ---- the web ------------------------------------------------------------------------------
    async def _web(self, scope, receive, send) -> None:  # type: ignore[no-untyped-def]
        if scope["method"] not in ("GET", "HEAD"):
            await _json(405, "not_allowed")(scope, receive, send)
            return
        path = scope["path"].lstrip("/")
        if path.split("/", 1)[0] in _NOT_SPA or not _safe_segments(path):
            await _json(404, "not_found")(scope, receive, send)
            return
        if path:
            candidate = (self.root / path).resolve()
            if candidate.is_relative_to(self.root) and candidate.is_file() and candidate.name != "index.html":
                # Vite puts content-hashed files under assets/: safe to cache for good.
                cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
                await FileResponse(candidate, headers={"cache-control": cache})(scope, receive, send)
                return
            if "." in path.rsplit("/", 1)[-1]:
                await _json(404, "not_found")(scope, receive, send)  # a missing file is never HTML (F-15)
                return
        if not self.index.refresh():
            await _json(503, "no_build", "หน้าเว็บกำลังอัปเดต ลองใหม่อีกครั้ง")(scope, receive, send)
            return
        await FileResponse(self.index.path, headers={"cache-control": "no-cache",
                                                     "content-security-policy": self.index.csp})(scope, receive, send)

    # ---- /api → ② -----------------------------------------------------------------------------
    async def _api(self, scope, receive, send, rid: str) -> None:  # type: ignore[no-untyped-def]
        if self.core is None or not _safe_segments(scope["path"]):
            await _json(404, "not_found")(scope, receive, send)
            return
        body = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body += message.get("body", b"")
            if len(body) > MAX_BODY_BYTES:
                await _json(413, "too_large")(scope, receive, send)
                return
            if not message.get("more_body"):
                break
        raw_path = scope.get("raw_path") or scope["path"].encode()
        target = self.core + raw_path.decode("latin-1")
        if scope.get("query_string"):
            target += "?" + scope["query_string"].decode("latin-1")
        headers = [(k, v) for k, v in scope.get("headers") or () if k.lower() not in _DROP_UP]
        headers += [(b"x-request-id", rid.encode()), (b"x-forwarded-proto", scope.get("scheme", "http").encode())]
        assert self._client is not None, "lifespan not started"
        events = scope["path"] == "/api/events"
        request = self._client.build_request(scope["method"], httpx.URL(target), headers=headers, content=bytes(body),
                                             timeout=self._stream_timeout if events else self._timeout)
        try:
            upstream = await self._client.send(request, stream=True)
        except httpx.HTTPError as exc:
            log.warning("② not reached (%s) rid=%s", type(exc).__name__, rid)
            await _json(503, "core_unavailable", "ต่อระบบหลักไม่ได้ ลองใหม่อีกครั้ง")(scope, receive, send)
            return
        try:
            if 300 <= upstream.status_code < 400:
                log.error("② answered a redirect (%d): not followed rid=%s", upstream.status_code, rid)
                await _json(502, "bad_gateway")(scope, receive, send)
                return
            out = [(k, v) for k, v in upstream.headers.raw if k.lower() not in _DROP_DOWN]
            await send({"type": "http.response.start", "status": upstream.status_code, "headers": out})
            await self._pump(upstream, receive, send, rid)
        finally:
            await upstream.aclose()

    @staticmethod
    async def _pump(upstream: httpx.Response, receive, send, rid: str) -> None:  # type: ignore[no-untyped-def]
        """Pass ②'s bytes on as they come (no buffering: SSE, F-18); stop when the browser leaves."""

        async def copy() -> None:
            async for chunk in upstream.aiter_raw():
                if chunk:
                    await send({"type": "http.response.body", "body": chunk, "more_body": True})
            await send({"type": "http.response.body", "body": b"", "more_body": False})

        async def gone() -> None:
            while (await receive())["type"] != "http.disconnect":
                pass

        copying, leaving = asyncio.create_task(copy()), asyncio.create_task(gone())
        done, _ = await asyncio.wait({copying, leaving}, return_when=asyncio.FIRST_COMPLETED)
        for task in (copying, leaving):
            if not task.done():
                task.cancel()
        await asyncio.gather(copying, leaving, return_exceptions=True)
        if copying in done and copying.exception() is not None:
            log.warning("answer from ② cut off (%s) rid=%s", type(copying.exception()).__name__, rid)


def create_app(dist: Path | None = None, core: str | None = None, from_env: bool = True) -> Frontend:
    """Raises ConfigError (⑤ does not start) for a bad CORE_API_URL or no built web."""
    if from_env:
        core = core_url(os.environ.get("CORE_API_URL")) if core is None else core_url(core)
        dist = dist or Path(os.environ.get("WEB_DIST", "").strip() or ROOT / "web" / "dist")
    else:
        core = core_url(core)
    assert dist is not None
    if not (Path(dist) / "index.html").is_file():
        raise ConfigError(f"no built web at {dist} (run: npm run build in web/)")
    return Frontend(Path(dist), core)


def _setup_logging() -> None:
    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stderr)]
    log_dir = os.environ.get("LOG_DIR", "").strip()
    if log_dir:
        Path(log_dir).mkdir(parents=True, exist_ok=True)
        handlers.append(logging.FileHandler(Path(log_dir) / "frontend.log", encoding="utf-8"))
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s", handlers=handlers)
    logging.getLogger("httpx").setLevel(logging.WARNING)


OWN_KEYS = ("FRONTEND_HOST", "FRONTEND_PORT", "CORE_API_URL", "WEB_DIST", "FRONTEND_API_TIMEOUT_S", "LOG_DIR")


def main() -> None:
    import uvicorn
    from dotenv import dotenv_values

    env_file = ROOT / ".env"
    if env_file.exists():  # this PC only; a server gives ⑤ its own environment
        values = dotenv_values(env_file)
        for key in OWN_KEYS:
            if values.get(key) and key not in os.environ:
                os.environ[key] = values[key]  # only ⑤'s own settings, never a secret
    _setup_logging()
    try:
        app = create_app()
    except ConfigError as exc:
        log.error("not started: %s", exc)
        raise SystemExit(2) from None
    host, port = os.environ.get("FRONTEND_HOST", "127.0.0.1"), int(os.environ.get("FRONTEND_PORT", "8500"))
    log.info("web from %s · /api → %s", app.root, app.core or "not forwarded (CORE_API_URL empty)")
    uvicorn.run(app, host=host, port=port, access_log=False, log_config=None, timeout_graceful_shutdown=5)


if __name__ == "__main__":
    main()
