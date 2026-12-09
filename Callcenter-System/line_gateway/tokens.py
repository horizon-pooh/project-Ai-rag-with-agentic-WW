"""Secrets of ④: LINE channel access tokens (one per OA) and the service tokens ② may use.

Owner's choice 2026-11-27 ("ok ก"): ④ keeps them in its own config, keyed by the store's
line_channel_ref, and never asks ② for a store list. Read again every LINE_GATEWAY_RELOAD_S (60 s)
so a new or rotated token needs no restart (G-03, G-07), and at once (at most every 5 s) when ② asks
for a ref ④ does not know yet (R8).

Source: the dotenv file LINE_GATEWAY_SECRETS_FILE when set (server: a file only ④'s account can
read, S10); "env" or unset = this process's environment (tests). Keys:
    LINE_CHANNEL_ACCESS_TOKEN__<REF>   one per OA (same names as the old .env)
    LINE_GATEWAY_ACCEPT_TOKENS         service tokens ② may send, comma-separated (2 while rotating)
Values never appear in logs, exceptions or repr().
"""

from __future__ import annotations

import hmac
import logging
import os
import re
import threading
import time
from collections.abc import Mapping

from dotenv import dotenv_values

from line_gateway.line_api import LineClient

log = logging.getLogger("line_gateway.tokens")

PREFIX = "LINE_CHANNEL_ACCESS_TOKEN__"
REF = re.compile(r"[A-Za-z0-9_]{1,40}")
UNKNOWN_RELOAD_GAP_S = 5.0


def reload_seconds() -> float:
    raw = os.environ.get("LINE_GATEWAY_RELOAD_S", "").strip()
    return max(0.5, float(raw)) if raw else 60.0


class TokenStore:
    def __init__(self, secrets_file: str | None = None) -> None:
        self.secrets_file = secrets_file if secrets_file is not None else os.environ.get("LINE_GATEWAY_SECRETS_FILE", "").strip()
        self._lock = threading.Lock()
        self._clients: dict[str, tuple[str, LineClient]] = {}
        self._accept: tuple[str, ...] = ()
        self._retired: list[LineClient] = []
        self._last_load = 0.0
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.load()

    # -- reading --------------------------------------------------------------------------------
    def _read(self) -> Mapping[str, str | None]:
        if self.secrets_file and self.secrets_file != "env":
            return dotenv_values(self.secrets_file)
        return os.environ

    def load(self) -> None:
        try:
            values = self._read()
        except OSError as exc:  # keep what we have: a bad file must not cut every store off
            log.error("secrets file not readable (%s): keeping the tokens loaded before", type(exc).__name__)
            return
        tokens = {k[len(PREFIX):].upper(): v.strip() for k, v in values.items()
                  if k.startswith(PREFIX) and v and v.strip() and REF.fullmatch(k[len(PREFIX):])}
        accept = tuple(t.strip() for t in (values.get("LINE_GATEWAY_ACCEPT_TOKENS") or "").split(",") if t.strip())
        with self._lock:
            old_retired, self._retired = self._retired, []
            new: dict[str, tuple[str, LineClient]] = {}
            for ref, token in tokens.items():
                current = self._clients.get(ref)
                if current and hmac.compare_digest(current[0], token):
                    new[ref] = current
                else:
                    new[ref] = (token, LineClient(token))
                    if current:
                        self._retired.append(current[1])  # closed next round: a stream may still use it
            self._retired += [c for ref, (_, c) in self._clients.items() if ref not in new]
            changed = set(new) != set(self._clients) or any(self._clients.get(r) is not new[r] for r in new)
            self._clients, self._accept, self._last_load = new, accept, time.monotonic()
        for client in old_retired:
            client.close()
        if changed:
            log.info("tokens loaded: %d OA(s), %d service token(s)", len(new), len(accept))
        if not accept:
            log.error("LINE_GATEWAY_ACCEPT_TOKENS is empty: every call from ② gets 403")

    # -- use --------------------------------------------------------------------------------------
    def accepts(self, token: str) -> bool:
        with self._lock:
            accept = self._accept
        ok = False
        for t in accept:  # constant time per value; every value is compared
            ok |= hmac.compare_digest(t.encode(), token.encode())
        return ok

    def client(self, ref: str) -> LineClient | None:
        key = ref.upper()
        with self._lock:
            found = self._clients.get(key)
            stale = time.monotonic() - self._last_load >= UNKNOWN_RELOAD_GAP_S
        if found is None and stale:
            self.load()  # R8: a new store's token may have just been added
            with self._lock:
                found = self._clients.get(key)
        return found[1] if found else None

    def count(self) -> int:
        with self._lock:
            return len(self._clients)

    # -- timer --------------------------------------------------------------------------------------
    def start(self) -> None:
        def run() -> None:
            while not self._stop.wait(reload_seconds()):
                self.load()

        self._thread = threading.Thread(target=run, name="token-reload", daemon=True)
        self._thread.start()

    def close(self) -> None:
        self._stop.set()
        with self._lock:
            clients = [c for _, c in self._clients.values()] + self._retired
            self._clients, self._retired = {}, []
        for c in clients:
            c.close()
