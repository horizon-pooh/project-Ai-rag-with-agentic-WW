"""Verify that a webhook request really comes from LINE (X-Line-Signature).

LINE signs the raw request body with HMAC-SHA256 using the branch's channel secret and
sends the base64 digest in the X-Line-Signature header. Verify against the exact bytes
received, before parsing JSON (DESIGN §7).
"""

from __future__ import annotations

import base64
import hashlib
import hmac


def compute_signature(channel_secret: str, body: bytes) -> str:
    digest = hmac.new(channel_secret.encode("utf-8"), body, hashlib.sha256).digest()
    return base64.b64encode(digest).decode("ascii")


def verify_signature(channel_secret: str, body: bytes, signature: str | None) -> bool:
    if not channel_secret or not signature:
        return False
    return hmac.compare_digest(compute_signature(channel_secret, body), signature.strip())
