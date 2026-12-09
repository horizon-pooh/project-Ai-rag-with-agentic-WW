"""Set a person's role by hand, outside the web (DESIGN §4 "0011", §8).

For the first admin right after migration 0011, or to recover when no admin can log in. Day to
day, roles are set on the Admin page. Run from the project root:

    python scripts/grant_role.py EXAMPLE\\somchai admin    # admin | dev | user (role_source manual)
    python scripts/grant_role.py EXAMPLE\\somchai --auto   # back to auto: recomputed at next login
    python scripts/grant_role.py EXAMPLE\\somchai --show   # print the current role, change nothing

The person must have logged in once (the row comes from AD at login). The row is found by
domain + username, then changed by its id, which is tied to the AD objectGUID. Connects with
MIGRATE_DATABASE_URL when it is set (the table owner), else DATABASE_URL. The change is written
to admin_audit_log by the database trigger with actor = NULL (the system), and the person's live
sessions are revoked so the new role applies from their next login.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

from app.db import connect, owner_database_url  # noqa: E402

ROLES = ("admin", "dev", "user")  # 'user' was 'staff' before migration 0014


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("account", help=r"DOMAIN\username, e.g. EXAMPLE\somchai")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("role", nargs="?", choices=ROLES)
    group.add_argument("--auto", action="store_true", help="remove the manual role; the next login recomputes it")
    group.add_argument("--show", action="store_true", help="print the current role only")
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")

    if "\\" not in args.account:
        print(r"use DOMAIN\username, e.g. EXAMPLE\somchai")
        return 2
    domain, username = (p.strip() for p in args.account.split("\\", 1))

    with connect(owner_database_url()) as conn:
        rows = conn.execute(
            """
            SELECT id, role, role_source, active FROM staff_users
            WHERE ad_domain = upper(%s) AND lower(ad_username) = lower(%s)
            FOR UPDATE
            """,
            (domain, username),
        ).fetchall()
        if not rows:
            print("not found: the person must log in once first (the row is created from AD at login)")
            return 1
        if len(rows) > 1:
            print(f"{len(rows)} rows share this username (reused in AD); fix by id with SQL")
            return 1
        row = rows[0]
        before = f"role={row['role'] or '-'} source={row['role_source'] or '-'} active={row['active']}"
        if args.show:
            print(f"staff_users.id={row['id']} {before}")
            return 0

        role, source = (None, None) if args.auto else (args.role, "manual")
        conn.execute("SELECT set_config('app.actor_user_id', '', true)")  # actor = the system
        conn.execute(
            "UPDATE staff_users SET role = %s, role_source = %s WHERE id = %s",
            (role, source, row["id"]),
        )
        revoked = conn.execute(
            "UPDATE staff_sessions SET revoked_at = now() WHERE user_id = %s AND revoked_at IS NULL",
            (row["id"],),
        ).rowcount
    print(f"staff_users.id={row['id']} {before} -> role={role or '-'} source={source or '-'}; sessions revoked: {revoked}")
    if not row["active"]:
        print("note: this account is blocked (active = false); it still cannot log in")
    return 0


if __name__ == "__main__":
    sys.exit(main())
