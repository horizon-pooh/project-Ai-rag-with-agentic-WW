"""Dev only: add, update, list or remove test stores, one per test LINE OA (DESIGN §1 "OA ทดสอบ", §10.1).

Not a migration on purpose: migrations also run on the production server, where an active
test store would make the app stop at start-up (no LINE_CHANNEL_*__TEST* secrets there).
Only slugs that start with "test" are accepted, so this script can never change or delete a
real store. Run from the project root:

    python scripts/seed_test_branch.py                          # add or update store "test" (personal OA)
    python scripts/seed_test_branch.py --slug test2 --name "สาขาทดสอบ 2" --org-code H090
    python scripts/seed_test_branch.py --slug test2 --phone 02-000-0000   # change one field, keep the rest
    python scripts/seed_test_branch.py --office "สาขาทดสอบ"       # match staff by AD office instead of code
    python scripts/seed_test_branch.py --list                   # every store and whether its secrets are set
    python scripts/seed_test_branch.py --slug test2 --remove    # delete the store and all its data

The store code (store.store, the key every table points at since migration 0014) is set once,
when the store is added: --store, else LDAP_ORG_PREFIX + --org-code, else the slug in upper case
without "-" (TEST2). It is never changed afterwards (foreign keys have no ON UPDATE CASCADE).

Each store needs its own secrets in .env, named after its line_channel_ref (--ref, default =
the slug with "-" as "_"), upper case. For --slug test2:
    LINE_CHANNEL_SECRET__TEST2=...
    LINE_CHANNEL_ACCESS_TOKEN__TEST2=...
Webhook URL for that OA in the LINE console: https://<tunnel>/webhook/test2
Restart the app after any change: stores and secrets are loaded once at start-up.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import psycopg  # noqa: E402
from dotenv import load_dotenv  # noqa: E402

from app.auth.ldap import org_code_key, org_company_prefix  # noqa: E402
from app.db import connect, owner_database_url  # noqa: E402
from app.services.secrets import line_access_token_name, line_channel_secret_name  # noqa: E402

DEFAULT_SLUG = "test"
DEFAULT_NAMES = {"test": "สาขาทดสอบ (OA ส่วนตัว)"}
SLUG_RE = re.compile(r"^test[a-z0-9-]{0,36}$")  # store.slug CHECK ^[a-z0-9-]{2,40}$, test stores only
REF_RE = re.compile(r"^[A-Za-z0-9_]{1,40}$")  # store.line_channel_ref CHECK
STORE_RE = re.compile(r"^[A-Z0-9]{1,16}$")  # store.store CHECK (migration 0014)


def secrets_status(ref: str) -> str:
    names = (line_channel_secret_name(ref), line_access_token_name(ref))
    missing = [n for n in names if not os.environ.get(n, "").strip()]
    return "secrets ok" if not missing else "MISSING in .env: " + ", ".join(missing)


def default_store_code(slug: str, org: str | None) -> str:
    return f"{org_company_prefix()}{org}" if org else slug.replace("-", "").upper()[:16]


def add(
    slug: str,
    store: str | None,
    ref: str | None,
    name: str | None,
    phone: str | None,
    office: str | None,
    org_code: str | None,
) -> int:
    org = org_code_key(org_code)  # "<prefix>H090" or "H090" -> "H090"
    try:
        with connect() as conn:
            existing = conn.execute(
                "SELECT store, store_name, line_channel_ref FROM store WHERE slug = %s", (slug,)
            ).fetchone()
            if existing:
                if store is not None and store != existing["store"]:
                    print(f"store code is {existing['store']} and cannot change (remove and add again)")
                    return 2
                store = existing["store"]
            else:
                store = (store or default_store_code(slug, org)).strip().upper()
            if not STORE_RE.match(store):
                print("--store must be A-Z / 0-9 only, max 16, e.g. S017")
                return 2
            if ref is None:
                ref = existing["line_channel_ref"] if existing else slug.replace("-", "_")
            if not REF_RE.match(ref):
                print("--ref must be letters, digits or _ (max 40)")
                return 2
            if name is None:  # keep the current name; a new store gets a default one
                name = existing["store_name"] if existing else DEFAULT_NAMES.get(slug, f"สาขาทดสอบ ({slug})")
            row = conn.execute(
                """
                INSERT INTO store (store, slug, store_name, line_channel_ref, phone, ad_office_name, ad_org_code, active)
                VALUES (%(store)s, %(slug)s, %(name)s, %(ref)s, %(phone)s, %(office)s, %(org)s, true)
                ON CONFLICT (slug) DO UPDATE SET
                    store_name = EXCLUDED.store_name,
                    line_channel_ref = EXCLUDED.line_channel_ref,
                    phone = COALESCE(EXCLUDED.phone, store.phone),
                    ad_office_name = COALESCE(EXCLUDED.ad_office_name, store.ad_office_name),
                    ad_org_code = COALESCE(EXCLUDED.ad_org_code, store.ad_org_code),
                    active = true
                RETURNING store, store_name, line_channel_ref, ad_org_code, ad_office_name, (xmax = 0) AS inserted
                """,
                {
                    "store": store,
                    "slug": slug,
                    "name": name,
                    "ref": ref,
                    "phone": phone,
                    "office": office.strip() if office else None,
                    "org": org,
                },
            ).fetchone()
            # staff_users.store_id is set at login from the AD organisation code or office
            # (app/repositories/staff.py); staff who logged in before either was known here get it now.
            moved = conn.execute(
                """
                UPDATE staff_users u SET store_id = s.store
                FROM store s
                WHERE s.store = %s AND (s.ad_org_code = u.org_code OR s.ad_office_name = btrim(u.office))
                  AND u.store_id IS DISTINCT FROM s.store
                """,
                (row["store"],),
            ).rowcount
    except psycopg.errors.UniqueViolation as exc:  # the with-block rolled back: nothing changed
        column = (exc.diag.constraint_name or "").removeprefix("branches_").removeprefix("store_").removesuffix("_key")
        print(f"another store already uses this {column or 'value'}; nothing changed (see --list)")
        return 1
    ref = row["line_channel_ref"]
    print(f"{'added' if row['inserted'] else 'updated'} store={row['store']} slug={slug} ref={ref} name={row['store_name']}")
    print(f"  staff matched by: org code={row['ad_org_code'] or '-'}  office={row['ad_office_name'] or '-'}"
          f"  (staff rows moved to this store now: {moved})")
    print(f"  .env: {line_channel_secret_name(ref)}, {line_access_token_name(ref)}  -> {secrets_status(ref)}")
    print(f"  webhook URL: https://<tunnel>/webhook/{slug}")
    print("  restart the app: stores and secrets are loaded once at start-up")
    return 0


def list_stores() -> int:
    with connect() as conn:
        rows = conn.execute(
            "SELECT store, slug, store_name, line_channel_ref, ad_org_code, ad_office_name, active FROM store ORDER BY store"
        ).fetchall()
    if not rows:
        print("no stores")
    for r in rows:
        status = secrets_status(r["line_channel_ref"]) if r["active"] else "inactive"
        print(
            f"store={r['store']} slug={r['slug']} ref={r['line_channel_ref']} org={r['ad_org_code'] or '-'} "
            f"office={r['ad_office_name'] or '-'} active={r['active']}  {status}  name={r['store_name']}"
        )
    return 0


def remove(slug: str) -> int:
    """Delete a test store and everything stored for it.

    LINE user ids differ between Providers, so test data can never be carried over
    (DESIGN §10.1). Deleting line_customer removes the customer tables by CASCADE (conversations,
    ticket_message, tickets, ticket_events, outbound_deliveries); line_raw_events
    (the stored events, also the worker queue) is deleted by store; staff_users.store_id becomes
    NULL. Add any new table that does not hang off line_customer here. No files: media is kept as a
    link only (migration 0016).
    """
    with connect(owner_database_url()) as conn:
        found = conn.execute("SELECT store FROM store WHERE slug = %s", (slug,)).fetchone()
        if found is None:
            print(f"no store with slug {slug}")
            return 1
        store = found["store"]
        customers = conn.execute("DELETE FROM line_customer WHERE store_id = %s", (store,)).rowcount
        events = conn.execute("DELETE FROM line_raw_events WHERE store_id = %s", (store,)).rowcount
        conn.execute("DELETE FROM store WHERE store = %s", (store,))
    print(f"removed store={store} slug={slug}, {customers} customer(s) and {events} stored event(s)")
    print("restart the app, and remove its LINE_CHANNEL_* lines from .env if you no longer need them")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--slug", default=DEFAULT_SLUG, help='webhook path /webhook/<slug>; must start with "test"')
    parser.add_argument("--store", help='store code, e.g. S017 (only when adding; default LDAP_ORG_PREFIX + --org-code, else the slug)')
    parser.add_argument("--ref", help='line_channel_ref = the .env suffix (default: the slug, "-" as "_")')
    parser.add_argument("--name", help="store name shown on the web (kept when omitted on update)")
    parser.add_argument("--phone", help="store.phone, shown to customers when no staff is online")
    parser.add_argument("--office", help="exact AD physicalDeliveryOfficeName of the test staff")
    parser.add_argument("--org-code", help='store code from AD extensionAttribute3, e.g. S017 (the LDAP_ORG_PREFIX prefix is removed)')
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--remove", action="store_true", help="delete the store and its data")
    action.add_argument("--list", action="store_true", help="print every store, change nothing")
    # a piped console may not have Thai or "§" in its code page: never crash on printing
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")

    if args.list:
        return list_stores()
    slug = args.slug.strip().lower()
    if not SLUG_RE.match(slug):
        print('--slug must start with "test" and use only a-z, 0-9 and "-" (max 40), e.g. test2')
        return 2
    if args.remove:
        return remove(slug)
    return add(slug, args.store, args.ref, args.name, args.phone, args.office, args.org_code)


if __name__ == "__main__":
    sys.exit(main())
