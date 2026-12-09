"""Settings and secrets of ① Webhook Receiver.

Source: the dotenv file WEBHOOK_SECRETS_FILE (server: a file only ①'s account can read, S10; on
this PC the project .env when unset) or "env" = this process's environment (tests). Read again
on every store refresh, so a new store's secret needs no restart (W-04). Keys:

    LINE_CHANNEL_SECRET__<REF>   one per OA, REF = store.line_channel_ref upper case (as before)
    CORE_INTERNAL_URLS           ② internal ports, comma-separated: http(s)://host:port (W-12)
    CORE_INTERNAL_TOKEN          service token ① sends to ② (② accepts INTERNAL_WEBHOOK_TOKENS)

Nothing else is read: no database URL, PII key, LINE access token or AI key (W-11). Values never
appear in logs, exceptions or repr().
"""

from __future__ import annotations

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from dotenv import dotenv_values

SECRET_PREFIX = "LINE_CHANNEL_SECRET__"
REF = re.compile(r"[A-Za-z0-9_]{1,40}")


class ConfigError(Exception):
    """① does not start: the message names the setting, never its secret value."""


@dataclass(frozen=True)
class Secrets:
    channel: dict[str, str] = field(repr=False)  # REF upper → channel secret
    core_token: str = field(repr=False)
    core_urls: tuple[str, ...] = ()


def secrets_file() -> str:
    return os.environ.get("WEBHOOK_SECRETS_FILE", "").strip()


def read_values(path: str | None = None) -> Mapping[str, str | None]:
    path = secrets_file() if path is None else path
    if path and path != "env":
        return dotenv_values(path)
    return os.environ


def core_urls(raw: str | None) -> tuple[str, ...]:
    """Each value must be a bare http(s)://host[:port]: no user:password, path, query or fragment."""
    out: list[str] = []
    for item in (raw or "").split(","):
        item = item.strip()
        if not item:
            continue
        u = urlsplit(item)
        if (u.scheme not in ("http", "https") or not u.hostname or u.username or u.password
                or u.path not in ("", "/") or u.query or u.fragment):
            raise ConfigError(f"CORE_INTERNAL_URLS: {u.scheme or '?'}://{u.hostname or '?'} is not a bare http(s)://host:port")
        try:
            u.port
        except ValueError:
            raise ConfigError("CORE_INTERNAL_URLS: bad port") from None
        out.append(f"{u.scheme}://{u.netloc}")
    if not out:
        raise ConfigError("CORE_INTERNAL_URLS is empty: ① has no ② to pass webhooks to")
    return tuple(out)


def load(path: str | None = None) -> Secrets:
    values = read_values(path)
    token = (values.get("CORE_INTERNAL_TOKEN") or "").strip()
    if not token:
        raise ConfigError("CORE_INTERNAL_TOKEN is empty")
    channel = {k[len(SECRET_PREFIX):].upper(): v.strip() for k, v in values.items()
               if k.startswith(SECRET_PREFIX) and v and v.strip() and REF.fullmatch(k[len(SECRET_PREFIX):])}
    return Secrets(channel=channel, core_token=token, core_urls=core_urls(values.get("CORE_INTERNAL_URLS")))
