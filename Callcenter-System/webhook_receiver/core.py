"""① → ② calls, and the store list ① keeps.

Two ② machines (owner's choice W-D1 ก, 2026-11-27): ① has every ② internal URL and takes them in
turn; a ② that does not connect, times out, answers 5xx / a redirect / refuses our token is skipped
for the next one. Only when none takes the webhook does ① answer LINE 503 (LINE redelivers; ②
dedupes on webhookEventId, so a ② that stored it but answered late is harmless, W-03c).
Redirects are never followed (W-12). Timeout per ② call: WEBHOOK_FORWARD_TIMEOUT_S (default 5 s,
my choice; worst case with 2 ② = 2 × timeout before LINE gets 503).

Store list: GET /internal/stores every WEBHOOK_RELOAD_S (60 s), and at once for a slug ① does not
know, at most once every 5 s for all slugs together (R8, W-04b, W-15). The secrets file is read
again on every refresh.
"""

from __future__ import annotations

import base64
import itertools
import logging
import os
import threading
import time
from dataclasses import dataclass, field

import httpx

from webhook_receiver import config

log = logging.getLogger("webhook_receiver.core")
UNKNOWN_REFRESH_GAP_S = 5.0
DOWN_FOR_S = 10.0  # a ② that just failed is tried last for this long (W-M3: a dead port costs ~2 s to find on Windows)


def forward_timeout_s() -> float:
    raw = os.environ.get("WEBHOOK_FORWARD_TIMEOUT_S", "").strip()
    return min(max(float(raw), 0.5), 30.0) if raw else 5.0


def reload_seconds() -> float:
    raw = os.environ.get("WEBHOOK_RELOAD_S", "").strip()
    return max(1.0, float(raw)) if raw else 60.0


class Core:
    def __init__(self, urls: tuple[str, ...], token: str, timeout_s: float | None = None) -> None:
        t = forward_timeout_s() if timeout_s is None else timeout_s
        self.urls = urls
        self._token = token
        self._turn = itertools.count()
        self._down_until: dict[str, float] = {}
        self._timeout = httpx.Timeout(t, connect=min(2.0, t))
        # store list (a thread, every 60 s or for an unknown slug): plain client
        self._http = httpx.Client(timeout=self._timeout, follow_redirects=False, trust_env=False)
        # webhooks: async, made on the server's event loop (open()); no thread per call (LT-01 141 → ? /s)
        self._async: httpx.AsyncClient | None = None

    def open(self) -> None:
        self._async = httpx.AsyncClient(timeout=self._timeout, follow_redirects=False, trust_env=False,
                                        limits=httpx.Limits(max_connections=128, max_keepalive_connections=64))

    def set_token(self, token: str) -> None:
        self._token = token

    def _order(self) -> list[str]:
        k = next(self._turn) % len(self.urls)
        turn = [*self.urls[k:], *self.urls[:k]]
        now = time.monotonic()
        return [u for u in turn if self._down_until.get(u, 0) <= now] + [u for u in turn if self._down_until.get(u, 0) > now]

    def _failed(self, url: str) -> None:
        self._down_until[url] = time.monotonic() + DOWN_FOR_S

    def _headers(self, rid: str) -> dict[str, str]:
        return {"authorization": f"Bearer {self._token}", "x-request-id": rid}

    async def post_event(self, slug: str, body: bytes, rid: str) -> int:
        """What ① answers LINE: 200 · 400 / 404 / 413 as ② said · 503 when no ② took it."""
        payload = {"slug": slug, "body": base64.b64encode(body).decode("ascii")}
        for url in self._order():
            try:
                assert self._async is not None, "Core.open() first"
                r = await self._async.post(f"{url}/internal/events", json=payload, headers=self._headers(rid))
            except httpx.HTTPError as exc:
                log.warning("② %s: %s, trying the next", url, type(exc).__name__)
                self._failed(url)
                continue
            if r.status_code == 200:
                self._down_until.pop(url, None)
                return 200
            if r.status_code in (400, 404, 413):
                return r.status_code  # every ② would answer the same
            if r.status_code in (401, 403):
                log.error("② %s refused our token (%d): check CORE_INTERNAL_TOKEN / INTERNAL_WEBHOOK_TOKENS", url, r.status_code)
            else:
                log.warning("② %s answered %d, trying the next", url, r.status_code)
            self._failed(url)
        log.error("no ② took the webhook (slug=%s rid=%s): LINE gets 503 and redelivers", slug, rid)
        return 503

    def stores(self) -> list[dict] | None:
        for url in self.urls:
            try:
                r = self._http.get(f"{url}/internal/stores", headers=self._headers("stores-" + os.urandom(4).hex()))
            except httpx.HTTPError as exc:
                log.warning("② %s stores: %s", url, type(exc).__name__)
                continue
            if r.status_code == 200:
                try:
                    items = r.json()["items"]
                    if isinstance(items, list):
                        return [i for i in items if isinstance(i, dict)]
                except (ValueError, KeyError, TypeError):
                    pass
            log.warning("② %s stores answered %d", url, r.status_code)
        return None

    async def aclose(self) -> None:
        if self._async is not None:
            await self._async.aclose()
        self._http.close()


@dataclass(frozen=True)
class Channel:
    store: str
    ref: str
    secret: str | None = field(repr=False)


class Directory:
    """slug → Channel. Keeps the last good list when ② or the secrets file cannot be read."""

    def __init__(self, core: Core, secrets_path: str | None = None) -> None:
        self.core = core
        self._path = secrets_path
        self._lock = threading.Lock()
        self._refresh_lock = threading.Lock()
        self._by_slug: dict[str, Channel] = {}
        self._last_try = 0.0
        self.loaded = False  # a list came from ② at least once
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def refresh(self, only_if_stale: bool = False) -> None:
        with self._refresh_lock:
            if only_if_stale and time.monotonic() - self._last_try < UNKNOWN_REFRESH_GAP_S:
                return  # another unknown slug just asked: one refresh for all of them (W-15)
            self._last_try = time.monotonic()
            try:
                secrets = config.load(self._path)
            except (OSError, config.ConfigError) as exc:
                log.error("secrets not re-read (%s): keeping the ones loaded before", type(exc).__name__)
                secrets = None
            if secrets is not None:
                self.core.set_token(secrets.core_token)
            items = self.core.stores()
            if items is None:
                log.warning("store list not refreshed: no ② answered")
                return
            with self._lock:
                old = self._by_slug
            channel = secrets.channel if secrets is not None else {k: c.secret for k, c in ((c.ref.upper(), c) for c in old.values())}
            new: dict[str, Channel] = {}
            for i in items:
                slug, store, ref = i.get("slug"), i.get("store"), i.get("line_channel_ref")
                if not (isinstance(slug, str) and isinstance(store, str) and isinstance(ref, str)):
                    continue
                new[slug] = Channel(store=store, ref=ref, secret=channel.get(ref.upper()))
            with self._lock:
                self._by_slug = new
                self.loaded = True
            missing = sorted(c.ref for c in new.values() if not c.secret)
            if set(new) != set(old):
                log.info("stores: %d active%s", len(new), f" · no channel secret for ref {', '.join(missing)}" if missing else "")

    def known(self, slug: str) -> Channel | None:
        """No refresh: for the event loop (a dict look-up under a short lock)."""
        with self._lock:
            return self._by_slug.get(slug)

    def channel(self, slug: str) -> Channel | None:
        found = self.known(slug)
        if found is None:
            self.refresh(only_if_stale=True)  # R8: a store opened since the last refresh
            with self._lock:
                found = self._by_slug.get(slug)
        return found

    def count(self) -> int:
        with self._lock:
            return len(self._by_slug)

    def start(self) -> None:
        self.refresh()

        def run() -> None:
            while not self._stop.wait(reload_seconds()):
                self.refresh()

        self._thread = threading.Thread(target=run, name="store-refresh", daemon=True)
        self._thread.start()

    def close(self) -> None:
        self._stop.set()
