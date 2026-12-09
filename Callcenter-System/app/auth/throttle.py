"""Slow down repeated wrong passwords before AD locks the real account (DESIGN S14).

Counts tries per account (e.g. "user:EXAMPLE\\somchai") inside a sliding window, in PostgreSQL
(login_attempts, migration 0019), so every Core API machine shares one count and a restart keeps
it. Once an account reaches `max_failures`, further tries are refused until the oldest leaves
the window: the password is never sent to AD meanwhile.

A try is counted BEFORE AD is asked (`reserve`), so many tries at once cannot all reach AD
(C-05b: 20 at once all reached AD with the old in-memory counter). Then:
    wrong password                      the row stays (it is the failure)
    AD down / locked / must change      `cancel`: not counted, as before
    good password                       `reset`: the account starts from zero everywhere
No database → the caller refuses the login (503) instead of asking AD uncounted (C-05i).

Keep `max_failures` below the AD lockout threshold (ask IT for the real value).
Until 2026-11-27 this was an in-memory counter per process (2 machines = 10 tries reached AD).
"""

from __future__ import annotations

import math
import os
from collections.abc import Callable
from contextlib import AbstractContextManager
from datetime import timedelta

import psycopg

from app.repositories import login_attempts

WINDOW_DEFAULT_MINUTES = 3


class DbLoginThrottle:
    def __init__(
        self,
        max_failures: int = 5,
        window_seconds: int = WINDOW_DEFAULT_MINUTES * 60,
        connect: Callable[[], AbstractContextManager[psycopg.Connection]] | None = None,
    ) -> None:
        if connect is None:
            from app.db import connect as db_connect
            connect = db_connect
        self.max_failures = max_failures
        self.window = timedelta(seconds=window_seconds)
        self._connect = connect

    def reserve(self, key: str) -> tuple[int | None, int]:
        """(attempt id, 0): go ahead and ask AD · (None, seconds): refused, Retry-After.
        Raises psycopg.Error / PoolTimeout when the database cannot be reached."""
        with self._connect() as conn:
            attempt, wait = login_attempts.reserve(conn, login_attempts.account_hash(key),
                                                   max_failures=self.max_failures, window=self.window)
        return attempt, (math.ceil(wait) + 1 if attempt is None else 0)

    def cancel(self, attempt_id: int) -> None:
        with self._connect() as conn:
            login_attempts.cancel(conn, attempt_id)

    def reset(self, key: str) -> None:
        with self._connect() as conn:
            login_attempts.reset(conn, login_attempts.account_hash(key))


def window_from_env(env: dict[str, str] | os._Environ = os.environ) -> timedelta:
    """LOGIN_WINDOW_MINUTES as the sweeper needs it (same default and bounds as app/api/staff/config.py)."""
    try:
        minutes = int((env.get("LOGIN_WINDOW_MINUTES") or "").strip() or WINDOW_DEFAULT_MINUTES)
    except ValueError:
        minutes = WINDOW_DEFAULT_MINUTES
    return timedelta(minutes=min(max(minutes, 1), 24 * 60))


def user_key(netbios_domain: str, username: str) -> str:
    # Per account only: branch PCs share one public/NAT address, so a per-IP limit would
    # lock out the whole branch after one person's typos.
    return f"user:{netbios_domain.upper()}\\{username.strip().lower()}"
