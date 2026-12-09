"""LINE message types and errors shared by ② (ขั้น 1, 2026-11-27: the calls to LINE and the access
tokens moved to ④ line_gateway/; ② reaches it through app/gateway_client.py).

What follows describes the calls as they still behave, now made by ④ for ②:

Sending: only sendGuard calls reply/push/start_loading (STRUCTURE_UX §7: the single way out to LINE).
Reading: open_content streams what a customer sent (image, video, audio, file) straight to the
staff browser, nothing is written to disk (app/services/media.py, owner's order 2026-11-23:
media kept as a link only); get_profile reads only the customer's displayName
(app/services/customer_profiles.py, DESIGN §5). Sync httpx on purpose: the worker is sync
(DESIGN §1). Message text, file contents, names and LINE user ids never go into exceptions or logs
(the profile URL carries the user id: processes that call get_profile keep the `httpx` logger at
WARNING).
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Any

MAX_MESSAGES = 5  # LINE limit per reply/push call
MAX_TEXT = 5000  # LINE limit per text message
# LINE accepts only these (reference "Display a loading animation", read 2026-11-27; default 20).
LOADING_SECONDS = frozenset(range(5, 61, 5))
_MESSAGE_ID = re.compile(r"[0-9]{1,32}")  # LINE message ids are digits; keeps the URL path safe
_USER_ID = re.compile(r"U[0-9a-f]{32}")  # LINE user ids; keeps the URL path safe


class LineApiError(Exception):
    """A LINE API call failed. `retryable` = try again later (network, 429, 5xx)."""

    def __init__(self, status: int | None, detail: str, *, retryable: bool) -> None:
        super().__init__(f"LINE API {status or 'network'}: {detail}")
        self.status = status
        self.detail = detail
        self.retryable = retryable

    @property
    def invalid_reply_token(self) -> bool:
        return self.status == 400 and "reply token" in self.detail.lower()


class ProfileNotFound(LineApiError):
    """LINE answered 404 to a profile request: the user is not a friend of the OA or blocked it."""

    def __init__(self, detail: str = "") -> None:
        super().__init__(404, detail, retryable=False)


@dataclass
class ContentStream:
    """An open LINE content response. Iterate `chunks` once; it closes the response at the end
    (also when the reader stops early). Call `close` if `chunks` is never iterated."""

    content_type: str
    length: int | None
    chunks: Iterator[bytes]
    close: Callable[[], None]


def text_message(text: str) -> dict[str, Any]:
    return {"type": "text", "text": text[:MAX_TEXT]}
