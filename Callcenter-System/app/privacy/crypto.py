"""Field encryption for customer name and mobile (DESIGN §5, STRUCTURE_UX §9.1 #4, §9.4).

Only `line_customer.name_enc` and `line_customer.mobile_enc` are sealed; everything else is plain
in the first round. `mobile_hash` (HMAC-SHA256, its own key, `FieldCipher.phone_hash`) gives exact
phone search without decrypting; partial search is impossible by design.

Blob (bytea), self-describing so old rows still open after a key rotation:
    byte 0       format, 0x01 = AES-256-GCM
    bytes 1-2    key_version, unsigned big-endian (1..65535)
    bytes 3-14   nonce, 12 random bytes, new for every seal
    bytes 15-    ciphertext + 16-byte GCM tag
The 3 header bytes are authenticated together with the caller's AAD, so the format and
key_version cannot be swapped without `open` failing.

AAD binds a blob to its row and column, so a blob copied to another customer or from the name
column to the mobile column fails to open (use `customer_aad`):
    f"line_customer:{store_id}:{line_user_id}:mobile".encode()
    f"line_customer:{store_id}:{line_user_id}:name".encode()
Rows sealed before migration 0014 used "line_users:<numeric branch id>:...:phone|name";
scripts/reseal_customers.py moves them to the AAD above (`legacy_aad`).
Name capture: the name is the LINE profile displayName (DESIGN §5), sealed exactly like the
mobile with the ":name" AAD; nothing else is needed for it.

Keys (DESIGN §6: production reads them from the secret server, development from `.env`):
    PII_ENC_KEY_CURRENT=<n>        version used by new seals
    PII_ENC_KEY__V<n>=<base64 32>  one per version; v1 .. CURRENT+1 are loaded, absent ones
                                   (retired, or not added yet) are skipped, CURRENT must exist
    PII_HASH_KEY=<base64 32>       HMAC key for mobile_hash; never rotated without recomputing
                                   every mobile_hash from mobile_enc
Rotation: add V<n+1> to every process and restart (they can now open n+1), then set
CURRENT=n+1, then re-seal old rows (`key_version_of` finds them) before removing V<n>.
Losing the keys = names/phones cannot be recovered: back them up apart from the database.

Never log keys, plaintext or blobs; nothing here does, and repr() shows no key material.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import os
import struct
from collections.abc import Mapping
from typing import Literal

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.services.secrets import MissingSecret, SecretProvider

FORMAT_AES256GCM = 0x01
_HEADER = struct.Struct(">BH")  # format, key_version
_NONCE_BYTES = 12
_TAG_BYTES = 16
_KEY_BYTES = 32
_MAX_VERSION = 0xFFFF

CURRENT_NAME = "PII_ENC_KEY_CURRENT"
HASH_KEY_NAME = "PII_HASH_KEY"


class DecryptError(Exception):
    """A blob cannot be opened: wrong key or AAD, tampered, truncated, or unknown key_version."""


class KeyConfigError(RuntimeError):
    """A PII key secret is present but malformed. Raised at start-up (fail fast, DESIGN §6)."""


def enc_key_name(version: int) -> str:
    return f"PII_ENC_KEY__V{version}"


def customer_aad(store_id: str, line_user_id: str, column: Literal["name", "mobile"]) -> bytes:
    """The AAD convention for `line_customer` sealed columns (see module docstring)."""
    return f"line_customer:{store_id}:{line_user_id}:{column}".encode()


def legacy_aad(branch_id: int, line_user_id: str, column: Literal["name", "phone"]) -> bytes:
    """The AAD of rows sealed before migration 0014 (scripts/reseal_customers.py only)."""
    return f"line_users:{branch_id}:{line_user_id}:{column}".encode()


def key_version_of(blob: bytes) -> int:
    """key_version written in a blob, without decrypting (re-seal old rows after a rotation)."""
    if len(blob) < _HEADER.size:
        raise DecryptError("blob is too short")
    fmt, version = _HEADER.unpack_from(blob)
    if fmt != FORMAT_AES256GCM:
        raise DecryptError(f"unknown blob format {fmt}")
    return version


class FieldCipher:
    """AES-256-GCM seal/open for one field value, plus the phone search hash."""

    def __init__(self, keys: Mapping[int, bytes], current: int, hash_key: bytes) -> None:
        if current not in keys:
            raise KeyConfigError(f"no encryption key for current version {current}")
        if len(hash_key) != _KEY_BYTES:
            raise KeyConfigError(f"{HASH_KEY_NAME} must be 32 bytes")
        for version, key in keys.items():
            if not 1 <= version <= _MAX_VERSION or len(key) != _KEY_BYTES:
                raise KeyConfigError(f"encryption key v{version} must be 32 bytes, version 1..65535")
            if hmac.compare_digest(key, hash_key):  # DESIGN §5: the hash key is a separate key
                raise KeyConfigError(f"{HASH_KEY_NAME} must differ from every encryption key")
        self._aead = {version: AESGCM(key) for version, key in keys.items()}
        self._current = current
        self._hash_key = hash_key

    @property
    def key_version(self) -> int:
        """Version that new seals use (store it in the row's key_version column)."""
        return self._current

    def seal(self, plaintext: str, *, aad: bytes) -> bytes:
        if not aad:
            raise ValueError("aad is required (see customer_aad)")
        header = _HEADER.pack(FORMAT_AES256GCM, self._current)
        nonce = os.urandom(_NONCE_BYTES)
        sealed = self._aead[self._current].encrypt(nonce, plaintext.encode("utf-8"), header + aad)
        return header + nonce + sealed

    def open(self, blob: bytes, *, aad: bytes) -> str:
        blob = bytes(blob)  # psycopg may hand back a memoryview
        if len(blob) < _HEADER.size + _NONCE_BYTES + _TAG_BYTES:
            raise DecryptError("blob is too short")
        version = key_version_of(blob)
        aead = self._aead.get(version)
        if aead is None:
            raise DecryptError(f"no key loaded for key_version {version}")
        header, nonce = blob[: _HEADER.size], blob[_HEADER.size : _HEADER.size + _NONCE_BYTES]
        try:
            data = aead.decrypt(nonce, blob[_HEADER.size + _NONCE_BYTES :], header + aad)
        except InvalidTag:
            raise DecryptError("wrong key or aad, or the blob was modified") from None
        try:
            return data.decode("utf-8")
        except UnicodeDecodeError:
            raise DecryptError("decrypted value is not UTF-8") from None

    def phone_hash(self, digits: str) -> bytes:
        """HMAC-SHA256 over the normalized digits (phone.extract_phones / normalize_phone).

        Refuses anything but ASCII digits: a hash of "081-234-5678" would silently never match.
        """
        if not (digits.isascii() and digits.isdigit()):
            raise ValueError("phone_hash expects normalized digits only")
        return hmac.new(self._hash_key, digits.encode("ascii"), hashlib.sha256).digest()

    def __repr__(self) -> str:
        return f"FieldCipher(key_version={self._current}, versions={sorted(self._aead)})"


def _decode_key(name: str, value: str) -> bytes:
    try:
        key = base64.b64decode(value.strip(), validate=True)
    except (binascii.Error, ValueError):
        raise KeyConfigError(f"secret {name} is not valid base64") from None
    if len(key) != _KEY_BYTES:
        raise KeyConfigError(f"secret {name} must decode to 32 bytes")
    return key


def _parse_version(value: str) -> int:
    value = value.strip()
    if not value.isascii() or not value.isdigit() or not 1 <= int(value) <= _MAX_VERSION:
        raise KeyConfigError(f"secret {CURRENT_NAME} must be a whole number 1..65535")
    return int(value)


def load_cipher(provider: SecretProvider) -> FieldCipher:
    """Read every PII key through the provider; raise MissingSecret/KeyConfigError at start-up.

    Versions 1 .. CURRENT+1 are probed: older ones may be retired, CURRENT+1 lets a process
    open rows sealed by one that already moved to the next key during a rotation.
    """
    current = _parse_version(provider.get(CURRENT_NAME))
    keys: dict[int, bytes] = {}
    for version in range(1, min(current + 1, _MAX_VERSION) + 1):
        name = enc_key_name(version)
        try:
            value = provider.get(name)
        except MissingSecret:
            if version == current:
                raise
            continue
        keys[version] = _decode_key(name, value)
    hash_key = _decode_key(HASH_KEY_NAME, provider.get(HASH_KEY_NAME))
    return FieldCipher(keys, current, hash_key)
