"""Print fresh PII keys in the .env format read by app/privacy/crypto.py (DESIGN §5, §6).

Standard library only, so it runs before `cryptography` is installed. Nothing is written to
disk: copy the output into .env (development) or the secret server (production), then store
a copy apart from the database backups (STRUCTURE_UX §9.4). Lost keys = names and phones
can never be decrypted again.

    python scripts/gen_pii_keys.py              # first set: CURRENT=1, V1, hash key
    python scripts/gen_pii_keys.py --version 2  # one more encryption key for a rotation

The hash key is only in the first set: changing it means recomputing every line_customer.mobile_hash.
"""

from __future__ import annotations

import argparse
import base64
import secrets


def _key() -> str:
    return base64.b64encode(secrets.token_bytes(32)).decode("ascii")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--version", type=int, help="print only PII_ENC_KEY__V<version> (key rotation)")
    args = parser.parse_args()
    if args.version is not None:
        if not 1 <= args.version <= 0xFFFF:
            parser.error("--version must be 1..65535")
        print("# Add to every app process first, restart, then set PII_ENC_KEY_CURRENT to this version.")
        print(f"PII_ENC_KEY__V{args.version}={_key()}")
        return
    print("# PII keys: back up apart from the database. Lost keys = names/phones unrecoverable.")
    print("PII_ENC_KEY_CURRENT=1")
    print(f"PII_ENC_KEY__V1={_key()}")
    print(f"PII_HASH_KEY={_key()}")


if __name__ == "__main__":
    main()
