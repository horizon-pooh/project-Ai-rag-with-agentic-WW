"""② → ④ LINE Gateway (ขั้น 1, 2026-11-27). Same methods as the old LineClient, so sendGuard, outbox,
media, customer_profiles and the worker did not change.

② holds no LINE access token any more: it names the store by its line_channel_ref and ④ uses that
store's token (owner's choice "ok ก" 2026-11-27). One HTTP client per process, reused for every
call (stage 0 measured on this PC: a new client ~0.5 s, a reused one 1–5 ms).

Errors come back as LineApiError with LINE's own status, so callers decide as before. ④ down, ④
without a token for this store (404 unknown_channel), or ④ refusing ②'s service token (401/403) =
retryable: messages stay in the outbox and go out when ④ is back (G-04, G-11), with a log ERROR.

Env: LINE_GATEWAY_URL (default http://127.0.0.1:8300; production HTTPS with the internal CA),
LINE_GATEWAY_TOKEN (required: the app and the worker refuse to start without it).
"""

from __future__ import annotations

import logging
import os
import threading
import uuid
from dataclasses import dataclass
from typing import Any

import httpx

from app.line.client import (
    _MESSAGE_ID, _USER_ID, LOADING_SECONDS, MAX_MESSAGES, ContentStream, LineApiError, ProfileNotFound,
)

log = logging.getLogger("line_chat.gateway")

DEFAULT_URL = "http://127.0.0.1:8300"
# Each a little longer than ④'s own wait for LINE (line_gateway/line_api.py), so ④ answers first.
POST_TIMEOUT = httpx.Timeout(15.0, connect=3.0)
LOADING_TIMEOUT = httpx.Timeout(7.0, connect=3.0)
PROFILE_TIMEOUT = httpx.Timeout(7.0, connect=3.0)
CONTENT_TIMEOUT = httpx.Timeout(35.0, connect=3.0)
STICKER_TIMEOUT = httpx.Timeout(15.0, connect=3.0)

_shared: httpx.Client | None = None
_shared_lock = threading.Lock()


class GatewayConfigError(RuntimeError):
    """LINE_GATEWAY_TOKEN is missing: the app / worker refuses to start."""


def gateway_url() -> str:
    return os.environ.get("LINE_GATEWAY_URL", "").strip().rstrip("/") or DEFAULT_URL


def check_config() -> None:
    if not os.environ.get("LINE_GATEWAY_TOKEN", "").strip():
        raise GatewayConfigError("LINE_GATEWAY_TOKEN is not set (see .env.example)")


def _http() -> httpx.Client:
    global _shared
    with _shared_lock:
        if _shared is None:
            check_config()
            _shared = httpx.Client(
                base_url=gateway_url(),
                headers={"Authorization": f"Bearer {os.environ['LINE_GATEWAY_TOKEN'].strip()}"},
                timeout=POST_TIMEOUT,
                limits=httpx.Limits(max_connections=100, max_keepalive_connections=50),
            )
        return _shared


def close_shared() -> None:
    global _shared
    with _shared_lock:
        client, _shared = _shared, None
    if client is not None:
        client.close()


def _error(response: httpx.Response, ref: str, what: str, rid: str) -> LineApiError:
    status = response.status_code
    try:
        response.read()
        body = response.json()
    except (ValueError, httpx.HTTPError):
        body = None
    body = body if isinstance(body, dict) else {}
    if status == 502 and body.get("error") == "line_error":
        line_status = body.get("line_status")
        line_status = line_status if isinstance(line_status, int) else None
        detail = str(body.get("detail") or "")[:200]  # LINE's generic message, no customer data
        if what == "profile" and line_status == 404:
            return ProfileNotFound(detail)
        return LineApiError(line_status, detail, retryable=line_status is None or line_status == 429 or line_status >= 500)
    if status == 404 and body.get("error") == "unknown_channel":
        log.error("LINE gateway has no token for ref %s (%s) rid=%s: kept for retry", ref, what, rid)
        return LineApiError(None, "unknown_channel", retryable=True)
    if status == 400:
        log.error("LINE gateway refused %s as malformed rid=%s", what, rid)
        return LineApiError(400, "gateway_bad_request", retryable=False)
    log.error("LINE gateway answered %d to %s rid=%s", status, what, rid)
    return LineApiError(None, f"gateway_{status}", retryable=True)


def _network(exc: httpx.HTTPError, what: str, rid: str) -> LineApiError:
    log.warning("LINE gateway not reached for %s (%s) rid=%s", what, type(exc).__name__, rid)
    return LineApiError(None, f"gateway_{type(exc).__name__}", retryable=True)


def _stream(response: httpx.Response) -> ContentStream:
    def chunks():  # type: ignore[no-untyped-def]
        try:
            yield from response.iter_bytes()
        finally:
            response.close()

    length = response.headers.get("Content-Length", "")
    return ContentStream(
        content_type=response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower(),
        length=int(length) if length.isdigit() else None,
        chunks=chunks(),
        close=response.close,
    )


@dataclass(frozen=True)
class GatewayClient:
    """LINE for one store, through ④. `ref` = store.line_channel_ref."""

    ref: str

    def close(self) -> None:
        """Nothing to close per store: close_shared() closes the one HTTP client at shutdown."""

    def _post(self, what: str, body: dict[str, Any], timeout: httpx.Timeout) -> None:
        rid = uuid.uuid4().hex
        try:
            response = _http().post(f"/line/{self.ref}/{what}", json=body, timeout=timeout, headers={"X-Request-Id": rid})
        except httpx.HTTPError as exc:
            raise _network(exc, what, rid) from None
        if response.status_code != 204:
            raise _error(response, self.ref, what, rid)

    def reply(self, reply_token: str, messages: list[dict[str, Any]]) -> None:
        self._post("reply", {"reply_token": reply_token, "messages": messages[:MAX_MESSAGES]}, POST_TIMEOUT)

    def push(self, to: str, messages: list[dict[str, Any]], retry_key: str | None = None) -> None:
        # X-Line-Retry-Key (sent by ④) makes a retried push safe: LINE sends it once per key.
        self._post("push", {"to": to, "messages": messages[:MAX_MESSAGES], "retry_key": retry_key or str(uuid.uuid4())},
                   POST_TIMEOUT)

    def start_loading(self, line_user_id: str, seconds: int) -> None:
        if not _USER_ID.fullmatch(line_user_id):
            raise ValueError("malformed LINE user id")
        if seconds not in LOADING_SECONDS:
            raise ValueError("loading seconds must be 5, 10 … 60")
        self._post("loading", {"chat_id": line_user_id, "seconds": seconds}, LOADING_TIMEOUT)

    def get_profile(self, line_user_id: str) -> str:
        """displayName only ("" when LINE gives none). Raises ProfileNotFound / LineApiError / ValueError."""
        if not _USER_ID.fullmatch(line_user_id):
            raise ValueError("malformed LINE user id")
        rid = uuid.uuid4().hex
        try:
            response = _http().get(f"/line/{self.ref}/profile/{line_user_id}", timeout=PROFILE_TIMEOUT,
                                   headers={"X-Request-Id": rid})
        except httpx.HTTPError as exc:
            raise _network(exc, "profile", rid) from None
        if response.status_code != 200:
            raise _error(response, self.ref, "profile", rid)
        name = response.json().get("display_name")
        return name if isinstance(name, str) else ""

    def open_content(self, message_id: str, *, preview: bool = False) -> ContentStream | None:
        """A customer's file as a stream (nothing stored). None = LINE is still preparing it."""
        if not _MESSAGE_ID.fullmatch(message_id):
            raise ValueError("malformed LINE message id")
        return _open(f"/line/{self.ref}/content/{message_id}", {"preview": "true"} if preview else None,
                     CONTENT_TIMEOUT, self.ref, "content")


def _open(path: str, params: dict[str, str] | None, timeout: httpx.Timeout, ref: str, what: str) -> ContentStream | None:
    rid = uuid.uuid4().hex
    client = _http()
    try:
        response = client.send(client.build_request("GET", path, params=params, timeout=timeout,
                                                    headers={"X-Request-Id": rid}), stream=True)
    except httpx.HTTPError as exc:
        raise _network(exc, what, rid) from None
    if response.status_code == 200:
        return _stream(response)
    try:
        if response.status_code == 202:
            return None
        raise _error(response, ref, what, rid)
    finally:
        response.close()


class GatewayStickers:
    """Sticker images through ④ (④ alone calls LINE's sticker host)."""

    def close(self) -> None:
        """Shared HTTP client: closed by close_shared()."""

    def open(self, sticker_id: str) -> ContentStream:
        if not _MESSAGE_ID.fullmatch(sticker_id):
            raise ValueError("malformed sticker id")
        stream = _open(f"/line/sticker/{sticker_id}", None, STICKER_TIMEOUT, "-", "sticker")
        if stream is None:
            raise LineApiError(202, "", retryable=True)
        return stream
