"""ops_flags: operational switches (DESIGN §4.7)."""

from __future__ import annotations

import psycopg

KILL_SWITCH = "kill_switch"  # value true = the bot sends nothing (one switch for all branches)


def kill_switch_on(conn: psycopg.Connection) -> bool:
    row = conn.execute("SELECT value FROM ops_flags WHERE key = %s", (KILL_SWITCH,)).fetchone()
    return bool(row and row["value"] is True)
