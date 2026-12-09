"""Staff API settings from env, read once at start-up (bad values stop the app).

    SESSION_HOURS          session length = one shift (default 12, 1–24)
    LOGIN_MAX_FAILURES     wrong passwords per account before login is paused (default 5);
                           keep it below the AD lockout threshold (app/auth/throttle.py)
    LOGIN_WINDOW_MINUTES   sliding window for those failures (default 3, owner's decision 2026-11-05)
    LDAP_LABEL_<KEY>       name shown on the login page for LDAP_DOMAIN_<KEY> (default: NetBIOS name)
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass, field

from app.auth.ldap import LdapConfig


class StaffConfigError(RuntimeError):
    """An env value is invalid; the app refuses to start."""


def _int(env: Mapping[str, str], name: str, default: int, low: int, high: int) -> int:
    raw = (env.get(name) or "").strip()
    try:
        value = int(raw) if raw else default
    except ValueError:
        raise StaffConfigError(f"{name} must be a whole number") from None
    if not low <= value <= high:
        raise StaffConfigError(f"{name} must be between {low} and {high}")
    return value


@dataclass(frozen=True)
class StaffApiConfig:
    session_hours: int = 12
    login_max_failures: int = 5
    login_window_minutes: int = 3
    domain_labels: dict[str, str] = field(default_factory=dict)  # LDAP env key -> label

    @classmethod
    def from_env(cls, ldap: LdapConfig, env: Mapping[str, str] = os.environ) -> StaffApiConfig:
        return cls(
            session_hours=_int(env, "SESSION_HOURS", 12, 1, 24),
            login_max_failures=_int(env, "LOGIN_MAX_FAILURES", 5, 1, 100),
            login_window_minutes=_int(env, "LOGIN_WINDOW_MINUTES", 3, 1, 24 * 60),
            domain_labels={
                key: (env.get(f"LDAP_LABEL_{key}") or "").strip() or domain.netbios
                for key, domain in ldap.domains.items()
            },
        )
