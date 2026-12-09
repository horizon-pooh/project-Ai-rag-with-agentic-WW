"""④ may call only LINE's hosts (DESIGN §12 S9, code layer; the server firewall is the other layer).

A LINE_API_BASE / LINE_DATA_API_BASE / LINE_STICKER_BASE pointing anywhere else stops ④ at start-up
(G-06). On a test machine LINE_GATEWAY_ALLOW_LOCAL=1 also lets 127.0.0.1 / localhost through (a fake
LINE); never set it on a server.
"""

from __future__ import annotations

import os
from urllib.parse import urlsplit

LINE_HOSTS = frozenset({"api.line.me", "api-data.line.me", "stickershop.line-scdn.net"})
LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


class NotAllowed(RuntimeError):
    """A LINE address outside the allowlist: ④ refuses to start."""


def allow_local() -> bool:
    return os.environ.get("LINE_GATEWAY_ALLOW_LOCAL", "").strip() == "1"


def check(name: str, url: str) -> None:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if host in LINE_HOSTS and parts.scheme == "https" and parts.port in (None, 443):
        return
    if allow_local() and host in LOCAL_HOSTS and parts.scheme in ("http", "https"):
        return
    # The host is named (it is config, not customer data); the full URL is not.
    raise NotAllowed(f"{name} host {host or '?'} is not a LINE host (allowlist.py)")
