"""AI slots shared by every worker on every ② machine (DESIGN §9, docs/TEST_CASES.md AIC).

AI_CONCURRENCY is the limit for the whole system, not per process: the AI sees at most that many
requests at once however many Core API machines run (C-07 measured 8 with 4 per machine on 2).

A slot is a PostgreSQL session advisory lock (LOCK_CLASS, slot) for slot 0 .. size-1, the
two-number form, so it never meets the per-customer locks of the queue (one bigint key).
Each thread that asks the AI keeps its own autocommit connection for this (no transaction is left
open while the AI thinks, minutes at a time). The lock lives as long as that connection:

    - the answer, an AI error or a timeout → pg_advisory_unlock (AIC-05)
    - the machine dies → its connections drop → PostgreSQL frees the slots at once (AIC-03)
    - no database → SlotsUnavailable: the caller does not ask the AI unlimited (AIC-07)

Waiting = try every slot, then sleep WAIT_STEP_S, until the caller's deadline (AI_QUEUE_WAIT_S).
Connections: at most one per worker thread that has asked the AI (WORKER_THREADS per machine),
named line_chat_ai_slots in pg_stat_activity.
"""

from __future__ import annotations

import logging
import random
import threading
import time

import psycopg

log = logging.getLogger("line_chat.ai")

LOCK_CLASS = 1095322417  # 'AI_1' as 4 bytes; first number of pg_advisory_lock(int, int)
WAIT_STEP_S = 0.1
APPLICATION_NAME = "line_chat_ai_slots"


class SlotsUnavailable(Exception):
    """The slot database could not be reached: no slot, so no AI call."""


class SharedSlots:
    def __init__(self, size: int, *, conninfo: str | None = None) -> None:
        if size < 1:
            raise ValueError("size must be at least 1")
        self.size = size
        self._conninfo = conninfo
        self._local = threading.local()
        self._all: list[psycopg.Connection] = []
        self._all_lock = threading.Lock()

    def _conn(self) -> psycopg.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is not None and not conn.closed:
            return conn
        if self._conninfo is None:
            from app.db import database_url  # late: the client module stays importable without .env
            self._conninfo = database_url()
        try:
            conn = psycopg.connect(self._conninfo, autocommit=True, connect_timeout=5, application_name=APPLICATION_NAME)
        except psycopg.Error as exc:
            raise SlotsUnavailable(exc.__class__.__name__) from None
        self._local.conn = conn
        with self._all_lock:
            self._all.append(conn)
        return conn

    def _drop(self) -> None:
        conn = getattr(self._local, "conn", None)
        self._local.conn = None
        if conn is not None:
            try:
                conn.close()  # closing frees any lock it held
            except psycopg.Error:
                pass

    def acquire(self, timeout: float) -> int | None:
        """A free slot number, or None after `timeout` seconds. Raises SlotsUnavailable."""
        deadline = time.monotonic() + timeout
        start = random.randrange(self.size)  # machines do not all try slot 0 first
        while True:
            try:
                conn = self._conn()
                for i in range(self.size):
                    slot = (start + i) % self.size
                    if conn.execute("SELECT pg_try_advisory_lock(%s, %s)", (LOCK_CLASS, slot)).fetchone()[0]:
                        return slot
            except psycopg.Error as exc:
                self._drop()
                raise SlotsUnavailable(exc.__class__.__name__) from None
            if time.monotonic() >= deadline:
                return None
            time.sleep(min(WAIT_STEP_S, max(0.0, deadline - time.monotonic())))

    def release(self, slot: int) -> None:
        """Give the slot back. On a database error the connection is closed, which frees it too."""
        conn = getattr(self._local, "conn", None)
        if conn is None or conn.closed:
            return  # its connection is gone, and the lock with it
        try:
            conn.execute("SELECT pg_advisory_unlock(%s, %s)", (LOCK_CLASS, slot))
        except psycopg.Error as exc:
            log.warning("ai slot %d: unlock failed (%s), connection dropped", slot, exc.__class__.__name__)
            self._drop()

    def close(self) -> None:
        with self._all_lock:
            conns, self._all = self._all, []
        for conn in conns:
            try:
                conn.close()
            except psycopg.Error:
                pass
