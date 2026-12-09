"""Apply migrations/*.sql in file-name order. Run from the project root:

    python scripts/migrate.py            # apply pending files
    python scripts/migrate.py --status   # list applied / pending, change nothing

Each file runs in one transaction together with its row in schema_migrations, so a file is
either fully applied or not at all. An applied file whose checksum changed stops the run:
fix it with a new migration instead (DESIGN §4).

Connects with MIGRATE_DATABASE_URL when it is set (the role that owns the tables, after
scripts/roles.sql), else with DATABASE_URL.
"""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

from app.db import connect, owner_database_url  # noqa: E402

MIGRATIONS = ROOT / "migrations"

BOOTSTRAP = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    filename   text PRIMARY KEY,
    sha256     text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
)
"""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--status", action="store_true")
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")

    files = sorted(MIGRATIONS.glob("*.sql"))
    url = owner_database_url()
    with connect(url) as conn:
        conn.execute(BOOTSTRAP)
        conn.commit()
        applied = {r["filename"]: r["sha256"] for r in conn.execute("SELECT filename, sha256 FROM schema_migrations")}

    for name, digest in applied.items():
        path = MIGRATIONS / name
        if not path.exists():
            print(f"WARNING applied file is missing on disk: {name}")
        elif hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            print(f"STOP {name} changed after it was applied; add a new migration instead")
            return 1

    pending = [p for p in files if p.name not in applied]
    if args.status:
        for p in files:
            print(f"{'applied' if p.name in applied else 'pending'}  {p.name}")
        return 0
    if not pending:
        print("up to date")
        return 0

    for path in pending:
        sql = path.read_text(encoding="utf-8")
        with connect(url) as conn:  # one transaction per file
            conn.execute(sql)
            conn.execute(
                "INSERT INTO schema_migrations (filename, sha256) VALUES (%s, %s)",
                (path.name, hashlib.sha256(path.read_bytes()).hexdigest()),
            )
        print(f"applied  {path.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
