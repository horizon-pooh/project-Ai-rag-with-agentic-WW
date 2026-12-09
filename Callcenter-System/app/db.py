"""Postgres connections (psycopg 3, sync).

Sync on purpose: psycopg async refuses the ProactorEventLoop that uvicorn uses on Windows
(verified on the dev machine, DESIGN §1). Async endpoints hand DB work to a thread.

Connection pool (รอบ 9, 2026-11-27): the app (app/main.py lifespan) and the worker
(app/worker.py main) each open one pool per process with open_pool(); connect() then lends a
connection from it. Without an open pool (scripts, tests that do not start the app) connect()
opens a direct connection as before. Measured 2026-11-26 on the test PC: a new connection takes
~155 ms while a query takes < 1 ms, and 100 staff at once broke the app without a pool.

Not pooled: the LISTEN loops (web_notifier, worker listen_loop) keep their own connection, and
ping() (/healthz) opens a direct one so it proves the database can still be reached.

Env (optional; chosen values, not measured, adjust from load tests on the server):
DB_POOL_MIN (2), DB_POOL_MAX (20; the worker uses WORKER_THREADS + 2), DB_POOL_TIMEOUT_S (5: a
request waits this long for a free connection, then 503 busy), DB_APPLICATION_NAME (overrides
the name shown in pg_stat_activity; for tests).
"""

from __future__ import annotations

import logging
import os
import threading
from collections.abc import Iterator
from time import monotonic
from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool, PoolTimeout

__all__ = ["PoolTimeout", "close_pool", "connect", "database_url", "open_pool", "owner_database_url", "ping"]

log = logging.getLogger("line_chat.db")

POOL_MIN = 2
POOL_MAX = 20  # 2 ② machines × (20 app + 6 worker + 2 LISTEN + 6 AI slots, app/ai/slots.py) = 68 < max_connections 100
POOL_TIMEOUT_S = 5.0
CONNECT_TIMEOUT_S = 5
DIRECT_NAME = "line_chat_direct"

_pool: ConnectionPool | None = None
_pool_users = 0
_pool_lock = threading.Lock()


class DatabaseConfigError(RuntimeError):
    """DATABASE_URL is missing or a DB_POOL_* value is not usable: the app refuses to start."""


def database_url() -> str:
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        raise DatabaseConfigError("DATABASE_URL is not set (see .env.example)")
    return url


def owner_database_url() -> str:
    """For scripts that change the schema or remove a branch (scripts/migrate.py,
    scripts/seed_test_branch.py --remove): MIGRATE_DATABASE_URL = the role that owns the tables,
    once the roles are split (scripts/roles.sql); until then DATABASE_URL does both."""
    return os.environ.get("MIGRATE_DATABASE_URL", "").strip() or database_url()


def _env_number(name: str, default: float, minimum: float, cast: type = int) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = cast(raw)
    except ValueError:
        raise DatabaseConfigError(f"{name} must be a number") from None
    if value < minimum:
        raise DatabaseConfigError(f"{name} must be at least {minimum}")
    return value


def open_pool(application_name: str, *, max_size: int | None = None) -> ConnectionPool:
    """Open this process's pool (or reuse it: a test may start several apps in one process).
    Connections are made in the background, so the app still starts while PostgreSQL is down
    (/healthz then answers 503)."""
    global _pool, _pool_users
    with _pool_lock:
        if _pool is not None:
            _pool_users += 1
            return _pool
        min_size = int(_env_number("DB_POOL_MIN", POOL_MIN, 0))
        size = max_size if max_size is not None else int(_env_number("DB_POOL_MAX", POOL_MAX, 1))
        size = max(size, min_size, 1)
        timeout = float(_env_number("DB_POOL_TIMEOUT_S", POOL_TIMEOUT_S, 0.1, float))
        name = os.environ.get("DB_APPLICATION_NAME", "").strip() or application_name
        pool = ConnectionPool(
            database_url(),
            min_size=min(min_size, size),
            max_size=size,
            timeout=timeout,
            kwargs={"row_factory": dict_row, "connect_timeout": CONNECT_TIMEOUT_S, "application_name": name},
            name=name,
            open=False,
        )
        pool.open(wait=False)
        _pool, _pool_users = pool, 1
        log.info("database pool %s: %d-%d connections, wait %.1fs", name, pool.min_size, size, timeout)
        return pool


def close_pool() -> None:
    global _pool, _pool_users
    with _pool_lock:
        if _pool is None:
            return
        _pool_users -= 1
        if _pool_users > 0:
            return
        pool, _pool = _pool, None
    pool.close(timeout=5)


def ping(timeout_s: int = 2) -> bool:
    """True when the database answers `SELECT 1` within about `timeout_s` (libpq's minimum is 2 s).
    For /healthz: never raises, logs only the error's type (no address, no password)."""
    try:
        with psycopg.connect(database_url(), connect_timeout=timeout_s, application_name=DIRECT_NAME) as conn:
            conn.execute("SELECT 1")
        return True
    except Exception as exc:  # noqa: BLE001 - any failure means "down"
        logging.getLogger("line_chat.health").warning("healthz: database down (%s)", type(exc).__name__)
        return False


def _healthy_connection(pool: ConnectionPool) -> psycopg.Connection:
    """Borrow a connection that still answers. A connection the database dropped (restart,
    pg_terminate_backend) is handed back at once and the next one tried. Not the pool's own
    `check=`: it sleeps 1 s, 2 s, 4 s... between dead connections, so 6 dead ones took the whole
    5 s wait and the request got 503 (POOL-05, measured 2026-11-27)."""
    deadline = monotonic() + pool.timeout
    while True:
        conn = pool.getconn(timeout=max(deadline - monotonic(), 0.01))  # PoolTimeout when none is free
        try:
            ConnectionPool.check_connection(conn)
            return conn
        except Exception:  # noqa: BLE001 - dead: give it back (the pool replaces it), try the next
            pool.putconn(conn)
            if monotonic() >= deadline:
                raise PoolTimeout(f"no working connection in {pool.timeout:.1f}s") from None


@contextmanager
def connect(conninfo: str | None = None) -> Iterator[psycopg.Connection]:
    """A connection whose `with` block is one transaction: commit on success, rollback on error.
    From the pool when one is open (raises PoolTimeout after DB_POOL_TIMEOUT_S when all are in
    use); a direct connection otherwise or when `conninfo` is given."""
    pool = _pool
    if conninfo is None and pool is not None:
        conn = _healthy_connection(pool)
        try:
            with conn:  # commit / rollback; a pooled connection is not closed here
                yield conn
        finally:
            pool.putconn(conn)  # a broken one is thrown away and replaced by the pool
        return
    with psycopg.connect(conninfo or database_url(), row_factory=dict_row, connect_timeout=CONNECT_TIMEOUT_S,
                         application_name=os.environ.get("DB_APPLICATION_NAME", "").strip() or DIRECT_NAME) as conn:
        yield conn
