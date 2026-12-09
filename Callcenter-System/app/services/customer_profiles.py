"""Customer name from the LINE profile (DESIGN §5, migration 0006, API_CONTRACT TicketSummary).

    worker (after the reply and the image downloads)   ProfileFetcher.refresh_if_due(store, customer)
    worker (follow event)                              ProfileFetcher.refresh_line_user(store, LINE id)
    scripts/backfill_profiles.py                       customers never checked

Only the displayName is read (GatewayClient.get_profile → ④); no picture, status message or language is
fetched or stored (owner's decision 2026-11-05, PDPA data minimisation). The name is cleaned
(clean_name) and sealed into line_customer.name_enc with the ":name" AAD.

Due when never checked, `ok` older than 7 days, or `not_found` / `error` older than 1 hour; a cheap
SELECT decides, so most messages cost no LINE call. LINE is called outside any transaction; the
write is one short transaction with the row locked FOR UPDATE. The row has one key_version for
both blobs: a name sealed with a newer key re-seals the mobile in the same UPDATE.
A name that really changed (decrypted old vs new) tells the web `customer_updated` with the
customer's newest ticket.

Never raises: a failed refresh never fails or delays the worker job.
Logs carry line_customer.id, the status and changed yes/no only: never the name, never the LINE
user id (the `httpx` logger must stay at WARNING in processes that call this: its request lines
carry the profile URL).
"""

from __future__ import annotations

import logging
import unicodedata
from datetime import timedelta

from app.db import connect
from app.gateway_client import GatewayClient
from app.line.client import LineApiError, ProfileNotFound
from app.privacy.crypto import DecryptError, FieldCipher, customer_aad
from app.repositories import line_customer, tickets
from app.repositories.line_customer import ProfileStatus, ProfileTarget
from app.repositories.staff_events import notify_staff

log = logging.getLogger("line_chat.customer_profiles")

OK_EVERY = timedelta(days=7)  # a known name is asked for again after this
RETRY_EVERY = timedelta(hours=1)  # after not_found / error
MAX_NAME = 100


def clean_name(raw: str) -> str | None:
    """Control and format characters dropped (any whitespace becomes a space first), whitespace
    collapsed, trimmed, at most MAX_NAME characters; None when nothing is left."""
    chars = []
    for ch in raw:
        if ch.isspace():
            chars.append(" ")
        elif unicodedata.category(ch) not in ("Cc", "Cf", "Cs", "Co", "Cn"):
            chars.append(ch)
    name = " ".join("".join(chars).split())[:MAX_NAME].rstrip()
    return name or None


class ProfileFetcher:
    """Refreshes customer names with each store's own LINE client (worker process only)."""

    def __init__(self, clients: dict[str, GatewayClient], cipher: FieldCipher) -> None:
        self._clients = clients
        self._cipher = cipher

    # entry points (never raise) -------------------------------------------------------------
    def refresh_if_due(self, store_id: str, customer_id: int) -> str:
        """Fetch and store the name when due; returns "not_due", "skipped", "ok", "not_found"
        or "error". Never raises."""
        try:
            return self._refresh(store_id, customer_id)
        except Exception as exc:
            log.error("customer=%s profile refresh crashed (%s)", customer_id, exc.__class__.__name__)
            return "error"

    def refresh_line_user(self, store_id: str, line_user_id: str) -> str:
        """Same, for a follow event (only the LINE user id is known). Never raises."""
        try:
            with connect() as conn:
                customer_id = line_customer.find_id(conn, store_id, line_user_id)
        except Exception as exc:
            log.error("profile lookup crashed (%s)", exc.__class__.__name__)
            return "error"
        if customer_id is None:
            return "skipped"
        return self.refresh_if_due(store_id, customer_id)

    # the work ---------------------------------------------------------------------------------
    def _refresh(self, store_id: str, customer_id: int) -> str:
        with connect() as conn:
            target = line_customer.profile_due(conn, customer_id, ok_every=OK_EVERY, retry_every=RETRY_EVERY)
        if target is None:
            return "not_due"
        if target.store_id != store_id:
            log.error("customer=%s profile refresh asked with another store, skipped", customer_id)
            return "skipped"
        client = self._clients.get(store_id)
        if client is None:
            log.info("customer=%s profile skipped (store inactive)", customer_id)
            return "skipped"

        # LINE first, outside any transaction.
        status: ProfileStatus
        name: str | None = None
        reason = ""
        try:
            name = clean_name(client.get_profile(target.line_user_id))
            status = "ok"
        except ProfileNotFound:
            status = "not_found"
        except LineApiError as exc:
            status, reason = "error", f"LINE {exc.status or 'network'}"
        except ValueError:
            status, reason = "error", "malformed user id"

        stored = self._store(target, status, name)
        if stored is None:
            log.info("customer=%s profile skipped (refreshed meanwhile)", customer_id)
            return "skipped"
        status, changed = stored
        if status == "error" and not reason:
            reason = "mobile not re-sealed"
        log.info(
            "customer=%s profile %s changed=%s%s",
            customer_id, status, "yes" if changed else "no", f" ({reason})" if reason else "",
        )
        return status

    def _store(
        self, target: ProfileTarget, status: ProfileStatus, name: str | None
    ) -> tuple[ProfileStatus, bool] | None:
        """One short transaction; returns (status stored, whether the stored name changed).
        None = another worker refreshed this customer since profile_due read the row: nothing
        written."""
        cipher = self._cipher
        customer_id = target.customer_id
        with connect() as conn:
            row = line_customer.lock_sealed(conn, customer_id)
            if row is None or row.checked_at != target.checked_at:
                return None
            if status != "ok":
                line_customer.store_profile_status(conn, customer_id, status)  # an earlier name is kept
                return status, False

            name_aad = customer_aad(row.store_id, row.line_user_id, "name")
            mobile_aad = customer_aad(row.store_id, row.line_user_id, "mobile")
            old_name: str | None = None
            old_readable = True
            if row.name_enc is not None:
                try:
                    old_name = cipher.open(row.name_enc, aad=name_aad)
                except DecryptError:
                    old_readable = False  # replaced below by what LINE gives now
                    log.error("customer=%s stored name cannot be decrypted (key_version=%s)",
                              customer_id, row.key_version)
            changed = not old_readable or old_name != name
            rekey = row.key_version is not None and row.key_version != cipher.key_version
            if not changed and not (rekey and name is not None):
                line_customer.store_profile_status(conn, customer_id, "ok")  # same name, nothing to re-seal
                return "ok", False

            mobile_enc = row.mobile_enc
            if mobile_enc is not None and rekey:
                try:
                    mobile_enc = cipher.seal(cipher.open(mobile_enc, aad=mobile_aad), aad=mobile_aad)
                except DecryptError:
                    # Cannot bring the mobile to the current key: writing the name would leave the
                    # row with two key versions. Record the attempt only.
                    log.error("customer=%s mobile cannot be re-sealed (key_version=%s), name not stored",
                              customer_id, row.key_version)
                    line_customer.store_profile_status(conn, customer_id, "error")
                    return "error", False
            line_customer.store_profile_name(
                conn,
                customer_id,
                name_enc=cipher.seal(name, aad=name_aad) if name is not None else None,
                mobile_enc=mobile_enc,
                key_version=cipher.key_version,
            )
            if changed:
                ticket_id = tickets.newest_ticket_of_customer(conn, customer_id)
                if ticket_id is not None:
                    notify_staff(conn, "customer_updated", ticket_id=ticket_id)
            return "ok", changed
