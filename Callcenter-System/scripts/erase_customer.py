"""Erase everything stored about one customer (PDPA right to erasure; STRUCTURE_UX §9.1 #10, §9.4).

    python scripts/erase_customer.py --ticket 123              # dry run: counts only
    python scripts/erase_customer.py --customer 45             # same, by line_customer.id
    python scripts/erase_customer.py --ticket 123 --confirm

Without --confirm nothing is changed. Run from the project root; stop nothing first (the customer
is locked for the moment it takes, like the webhook and the worker lock them).

What is removed, in one transaction:
    line_raw_events    every stored LINE event of the customer (payload = what they typed)
    line_customer      name, mobile, LINE user id
      └ conversations → ticket_message → outbound_deliveries
                      → tickets        → ticket_events        by CASCADE
No files: media is kept as a link only (migration 0016); LINE holds the content and deletes it
itself after a while.

What stays:
    admin_audit_log    who looked at the full phone and when (ticket ids only, no customer data)
    backups            an older backup still holds the customer.

No record of the erasure is kept in the database: the table data_subject_requests was dropped in
migration 0014 (owner's table list, 2026-11-16), and with it the --check-restored step. Keep the
printed line (ids and counts only) in the DPO's own request log, and after restoring a backup
erase the customers on that log again by hand.

If the customer writes to the OA again they start as a new customer with no history.

Prints ids and counts only: never names, phones, message text or LINE user ids.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import psycopg  # noqa: E402
from dotenv import load_dotenv  # noqa: E402

from app.db import connect  # noqa: E402
from app.repositories import conversations  # noqa: E402

_COUNTS = {
    "conversations": "SELECT count(*) FROM conversations WHERE customer_id = %(customer)s",
    "messages": """
        SELECT count(*) FROM ticket_message m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.customer_id = %(customer)s""",
    "tickets": """
        SELECT count(*) FROM tickets t JOIN conversations c ON c.id = t.conversation_id
        WHERE c.customer_id = %(customer)s""",
    "ticket_events": """
        SELECT count(*) FROM ticket_events e
        JOIN tickets t ON t.id = e.ticket_id JOIN conversations c ON c.id = t.conversation_id
        WHERE c.customer_id = %(customer)s""",
    "raw_events": "SELECT count(*) FROM line_raw_events WHERE store_id = %(store)s AND line_user_id = %(line_user)s",
}


def _find(conn: psycopg.Connection, *, customer: int | None, ticket: int | None) -> dict | None:
    if ticket is not None:
        return conn.execute(
            """
            SELECT u.id, u.store_id, u.line_user_id FROM tickets t
            JOIN conversations c ON c.id = t.conversation_id
            JOIN line_customer u ON u.id = c.customer_id
            WHERE t.id = %s
            """,
            (ticket,),
        ).fetchone()
    return conn.execute("SELECT id, store_id, line_user_id FROM line_customer WHERE id = %s", (customer,)).fetchone()


def _counts(conn: psycopg.Connection, row: dict) -> dict[str, int]:
    params = {"customer": row["id"], "store": row["store_id"], "line_user": row["line_user_id"]}
    return {name: conn.execute(sql, params).fetchone()["count"] for name, sql in _COUNTS.items()}


def erase(*, customer: int | None, ticket: int | None, confirm: bool) -> int:
    with connect() as conn:
        found = _find(conn, customer=customer, ticket=ticket)
        if found is None:
            print("no such customer / ticket")
            return 1
        if not confirm:
            counts = _counts(conn, found)
            print(f"customer={found['id']} store={found['store_id']} would remove: {counts}")
            print("dry run: nothing changed. Add --confirm to erase (this cannot be undone).")
            return 0

    with connect() as conn:
        conversations.lock_customer(conn, found["id"])  # the webhook and the worker wait
        row = conn.execute(
            "SELECT id, store_id, line_user_id FROM line_customer WHERE id = %s FOR UPDATE", (found["id"],)
        ).fetchone()
        if row is None:
            print("the customer is already gone")
            return 1
        counts = _counts(conn, row)
        conn.execute(
            "DELETE FROM line_raw_events WHERE store_id = %s AND line_user_id = %s",
            (row["store_id"], row["line_user_id"]),
        )
        conn.execute("DELETE FROM line_customer WHERE id = %s", (row["id"],))

    print(f"erased customer={row['id']} store={row['store_id']}: {counts}")
    print("keep this line in the DPO's request log: the database keeps no record of the erasure")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    who = parser.add_mutually_exclusive_group(required=True)
    who.add_argument("--customer", type=int, help="line_customer.id")
    who.add_argument("--ticket", type=int, help="any ticket of the customer (the #id staff see)")
    parser.add_argument("--confirm", action="store_true", help="really erase (default: dry run)")
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")
    return erase(customer=args.customer, ticket=args.ticket, confirm=args.confirm)


if __name__ == "__main__":
    sys.exit(main())
