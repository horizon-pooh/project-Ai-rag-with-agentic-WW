"""LINE Messaging API calls for one OA (moved from app/line/client.py, ขั้น 1 2026-11-27).

Message text, file contents, names and LINE user ids never go into exceptions or logs (the profile
and loading URLs carry the user id: this process keeps the `httpx` logger at WARNING).

Env (optional, for a fake LINE on a test machine; checked against allowlist.py at start-up):
LINE_API_BASE (default https://api.line.me/v2/bot), LINE_DATA_API_BASE (default
https://api-data.line.me/v2/bot), LINE_STICKER_BASE (default STICKER_BASE). Read when a client is made.
"""

from __future__ import annotations

import os
import re
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import Any

import httpx

API = "https://api.line.me/v2/bot"
DATA_API = "https://api-data.line.me/v2/bot"  # message content (images...) lives on another host
# Not part of LINE's documented API: if it changes, staff see "[สติกเกอร์]" (STRUCTURE_UX 9.3).
STICKER_BASE = "https://stickershop.line-scdn.net/stickershop/v1/sticker"
MAX_MESSAGES = 5  # LINE limit per reply/push call
CONTENT_TIMEOUT = httpx.Timeout(30.0, connect=10.0)
PROFILE_TIMEOUT = httpx.Timeout(5.0, connect=3.0)
# Short: the AI answer waits for a loading call in flight (app/worker.py), so it must not hang.
LOADING_TIMEOUT = httpx.Timeout(5.0, connect=3.0)
STICKER_TIMEOUT = httpx.Timeout(10.0, connect=5.0)
# LINE accepts only these (reference "Display a loading animation", read 2026-11-27; default 20).
LOADING_SECONDS = frozenset(range(5, 61, 5))
MESSAGE_ID = re.compile(r"[0-9]{1,32}")  # LINE message ids are digits; keeps the URL path safe
USER_ID = re.compile(r"U[0-9a-f]{32}")  # LINE user ids; keeps the URL path safe
STICKER_ID = re.compile(r"[0-9]{1,32}")


class LineApiError(Exception):
    """A LINE API call failed. `status` None = network (no answer from LINE)."""

    def __init__(self, status: int | None, detail: str) -> None:
        super().__init__(f"LINE API {status or 'network'}")
        self.status = status
        self.detail = detail


def api_base() -> str:
    return os.environ.get("LINE_API_BASE", "").strip().rstrip("/") or API


def data_api_base() -> str:
    return os.environ.get("LINE_DATA_API_BASE", "").strip().rstrip("/") or DATA_API


def sticker_base() -> str:
    return os.environ.get("LINE_STICKER_BASE", "").strip().rstrip("/") or STICKER_BASE


@dataclass
class ContentStream:
    """An open LINE response. Iterate `chunks` once; it closes the response at the end."""

    content_type: str
    length: int | None
    chunks: Iterator[bytes]
    close: Callable[[], None]


def _detail(response: httpx.Response) -> str:
    """LINE error bodies carry a generic message (no customer data)."""
    try:
        response.read()
        body = response.json()
        return str(body.get("message", ""))[:200] if isinstance(body, dict) else ""
    except (ValueError, AttributeError, httpx.HTTPError):
        return ""


def _stream(response: httpx.Response) -> ContentStream:
    def chunks() -> Iterator[bytes]:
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


@dataclass
class LineClient:
    access_token: str = field(repr=False)
    timeout: float = 10.0
    _http: httpx.Client = field(init=False, repr=False)
    _data_base: str = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self._data_base = data_api_base()
        self._http = httpx.Client(
            base_url=api_base(),
            timeout=self.timeout,
            headers={"Authorization": f"Bearer {self.access_token}"},
        )

    def close(self) -> None:
        self._http.close()

    def _post(self, path: str, body: dict[str, Any], headers: dict[str, str] | None = None, *,
              ok: int = 200, timeout: httpx.Timeout | None = None) -> None:
        extra: dict[str, Any] = {} if timeout is None else {"timeout": timeout}
        try:
            response = self._http.post(path, json=body, headers=headers, **extra)
        except httpx.HTTPError:
            raise LineApiError(None, "network") from None
        if response.status_code == ok:
            return
        if response.status_code == 409 and headers and "X-Line-Retry-Key" in headers:
            return  # this retry key was already accepted: the push went out before
        raise LineApiError(response.status_code, _detail(response))

    def reply(self, reply_token: str, messages: list[dict[str, Any]]) -> None:
        self._post("/message/reply", {"replyToken": reply_token, "messages": messages[:MAX_MESSAGES]})

    def push(self, to: str, messages: list[dict[str, Any]], retry_key: str | None = None) -> None:
        # X-Line-Retry-Key makes a retried push safe: LINE sends it once per key.
        headers = {"X-Line-Retry-Key": retry_key or str(uuid.uuid4())}
        self._post("/message/push", {"to": to, "messages": messages[:MAX_MESSAGES]}, headers)

    def start_loading(self, line_user_id: str, seconds: int) -> None:
        """POST /v2/bot/chat/loading/start (success = 202). No message is sent."""
        self._post("/chat/loading/start", {"chatId": line_user_id, "loadingSeconds": seconds},
                   ok=202, timeout=LOADING_TIMEOUT)

    def get_profile(self, line_user_id: str) -> str:
        """displayName only (DESIGN §5, PDPA data minimisation); "" when LINE gives none."""
        try:
            response = self._http.get(f"/profile/{line_user_id}", timeout=PROFILE_TIMEOUT)
        except httpx.HTTPError:
            raise LineApiError(None, "network") from None
        if response.status_code != 200:
            raise LineApiError(response.status_code, _detail(response))
        try:
            body = response.json()
        except ValueError:
            body = None
        name = body.get("displayName") if isinstance(body, dict) else None
        return name if isinstance(name, str) else ""

    def open_content(self, message_id: str, *, preview: bool = False) -> ContentStream | None:
        """A customer's file as a stream (nothing stored). None = LINE answered 202 (still preparing)."""
        url = f"{self._data_base}/message/{message_id}/content" + ("/preview" if preview else "")
        try:
            response = self._http.send(self._http.build_request("GET", url, timeout=CONTENT_TIMEOUT), stream=True)
        except httpx.HTTPError:
            raise LineApiError(None, "network") from None
        if response.status_code == 200:
            return _stream(response)
        try:
            detail = _detail(response)
        finally:
            response.close()
        if response.status_code == 202:
            return None
        raise LineApiError(response.status_code, detail)


class StickerSource:
    """Sticker images by sticker id (one shared HTTP client, no token)."""

    def __init__(self) -> None:
        self.base = sticker_base()
        self._http = httpx.Client(timeout=STICKER_TIMEOUT)

    def close(self) -> None:
        self._http.close()

    def open(self, sticker_id: str) -> ContentStream:
        url = f"{self.base}/{sticker_id}/android/sticker.png"
        try:
            response = self._http.send(self._http.build_request("GET", url), stream=True)
        except httpx.HTTPError:
            raise LineApiError(None, "network") from None
        if response.status_code != 200:
            response.close()
            raise LineApiError(response.status_code, "")
        return _stream(response)
