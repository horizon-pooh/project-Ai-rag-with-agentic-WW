"""sendGuard: the only way a message leaves for LINE, for the bot and for staff (STRUCTURE_UX §7 #8).

Before every send it re-reads what may forbid the send, then picks reply or push:
reply while the token is unused and under 50 s old (no push quota), otherwise push.

Checks:
    - kill switch (ops_flags)
    - for an AI answer (`ai_conversation_id` given): the latest conversation status; no AI
      answer once a staff member has claimed the ticket (`human`) or the conversation ended
An AI answer whose conversation changed status while the AI was thinking is never stored
(customer_flow.store_ai_answer); ai_runs.cancelled_at would replace that check later.

show_loading: LINE's loading animation while the AI is searching (no message, nothing stored),
under the same checks as an AI answer: kill switch, conversation still bot/waiting.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from app.db import connect
from app.gateway_client import GatewayClient
from app.line.client import LineApiError
from app.repositories.conversations import status_of
from app.repositories.ops_flags import kill_switch_on

log = logging.getLogger("line_chat.send_guard")


@dataclass(frozen=True)
class SendResult:
    sent: bool
    method: str | None = None  # reply | push | loading
    drop_reason: str | None = None


class SendGuard:
    def __init__(self, clients: dict[str, GatewayClient]) -> None:
        self._clients = clients  # store code -> client with that store's token

    def send(
        self,
        *,
        store_id: str,
        to: str,
        messages: list[dict[str, Any]],
        reply_token: str | None = None,
        reply_token_expires_at: datetime | None = None,
        retry_key: str | None = None,
        ai_conversation_id: int | None = None,
    ) -> SendResult:
        """Send or drop. Raises LineApiError when LINE refuses (caller decides on retry).

        `ai_conversation_id`: set for an AI answer (or the echo stand-in); it is dropped
        when that conversation is no longer bot/waiting. Notices and staff replies leave it None.
        """
        client = self._clients.get(store_id)
        if client is None:
            return SendResult(False, drop_reason="store_inactive")
        with connect() as conn:
            if kill_switch_on(conn):
                return SendResult(False, drop_reason="kill_switch")
            if ai_conversation_id is not None:
                status = status_of(conn, ai_conversation_id)
                if status not in ("bot", "waiting"):
                    return SendResult(False, drop_reason=f"conversation_{status or 'missing'}")

        now = datetime.now(timezone.utc)
        if reply_token and reply_token_expires_at and reply_token_expires_at > now:
            try:
                client.reply(reply_token, messages)
                return SendResult(True, method="reply")
            except LineApiError as exc:
                if not exc.invalid_reply_token:
                    raise
                log.info("reply token rejected store=%s, falling back to push", store_id)
        client.push(to, messages, retry_key=retry_key)
        return SendResult(True, method="push")

    def show_loading(self, *, store_id: str, to: str, conversation_id: int, seconds: int) -> SendResult:
        """Show or drop the loading animation for the AI answer of `conversation_id`.
        Raises LineApiError when LINE refuses (caller decides whether to try again)."""
        client = self._clients.get(store_id)
        if client is None:
            return SendResult(False, drop_reason="store_inactive")
        with connect() as conn:
            if kill_switch_on(conn):
                return SendResult(False, drop_reason="kill_switch")
            status = status_of(conn, conversation_id)
        if status not in ("bot", "waiting"):
            return SendResult(False, drop_reason=f"conversation_{status or 'missing'}")
        client.start_loading(to, seconds)
        return SendResult(True, method="loading")
