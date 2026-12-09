"""Where the app gets secrets (LINE channel secret/token per branch, encryption keys).

DESIGN §6: one interface, `SecretProvider.get(name)`. A production deployment can plug in a
secret server here; `EnvSecretProvider` reads the process environment / `.env`.

Names (one set per `store.line_channel_ref`, e.g. ref "pilot"):
    LINE_CHANNEL_SECRET__PILOT        verifies X-Line-Signature on webhooks
    LINE_CHANNEL_ACCESS_TOKEN__PILOT  sends replies/pushes: read by ④ only (ขั้น 1), never by ②

Secret values never appear in exceptions, repr() or logs.
"""

from __future__ import annotations

import os
import re
from collections.abc import Mapping
from typing import Protocol

_REF = re.compile(r"^[A-Za-z0-9_]{1,40}$")


class MissingSecret(RuntimeError):
    """A required secret is absent or empty. Raised at start-up so the app fails fast."""


class SecretProvider(Protocol):
    def get(self, name: str) -> str: ...


class EnvSecretProvider:
    """Development source: environment variables (load `.env` before creating it)."""

    def __init__(self, env: Mapping[str, str] | None = None) -> None:
        self._env = os.environ if env is None else env

    def get(self, name: str) -> str:
        value = self._env.get(name, "")
        if not value.strip():
            raise MissingSecret(f"secret {name} is not set")
        return value

    def __repr__(self) -> str:
        return "EnvSecretProvider()"


def _ref_key(ref: str) -> str:
    if not _REF.match(ref):
        raise ValueError("line_channel_ref must be letters, digits or _ (max 40)")
    return ref.upper()


def line_channel_secret_name(ref: str) -> str:
    return f"LINE_CHANNEL_SECRET__{_ref_key(ref)}"


def line_access_token_name(ref: str) -> str:
    """The name ④ keeps the branch's access token under (line_gateway/tokens.py). ② never reads it;
    scripts/seed_test_branch.py uses the name to say where the token goes."""
    return f"LINE_CHANNEL_ACCESS_TOKEN__{_ref_key(ref)}"


