"""Handoff/ticket rules (DESIGN §3) as pure logic: no database, no LINE, no AI.

`decide(view, event)` says what must change; the repository layer applies the Decision in
one transaction with a conditional UPDATE (the row must still match `view`, otherwise the
caller re-reads and decides again — "first one wins").

Invariant (DESIGN §3, §4.5): conversation status and the open ticket move together
    bot     <=> no open ticket
    waiting <=> ticket "open"      (AI still answers product search)
    human   <=> ticket "assigned"  (AI stops: the only place it does)
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

Status = Literal["bot", "waiting", "human"]
TicketStatus = Literal["open", "assigned"]
HandoffReason = Literal["menu", "ai_failure", "keyword"]
CloseReason = Literal["user_resumed", "staff_closed", "timeout"]
TicketAction = Literal["open", "assign", "release", "close", "flag_unreachable"]

_EXPECTED_TICKET: dict[str, TicketStatus | None] = {"bot": None, "waiting": "open", "human": "assigned"}


class InvalidState(ValueError):
    """The stored conversation/ticket pair breaks the invariant: a bug or a manual DB edit."""


class TicketConflict(Exception):
    """The staff action no longer applies (someone else claimed, ticket already closed...)."""


@dataclass(frozen=True)
class View:
    status: Status
    ticket_status: TicketStatus | None = None
    assignee_id: int | None = None

    def __post_init__(self) -> None:
        if _EXPECTED_TICKET.get(self.status, "x") != self.ticket_status:
            raise InvalidState(f"status={self.status} with ticket={self.ticket_status}")
        if (self.ticket_status == "assigned") != (self.assignee_id is not None):
            raise InvalidState("assignee_id must be set exactly when the ticket is assigned")


# ---- events -------------------------------------------------------------------------------

@dataclass(frozen=True)
class RequestStaff:
    """Customer pressed/typed "ติดต่อพนักงาน" (menu/keyword) or a rule decided to hand off."""
    reason: HandoffReason


@dataclass(frozen=True)
class CustomerResume:
    """Customer pressed/typed "คุยกับ AI"."""


@dataclass(frozen=True)
class CustomerMessage:
    """Any other customer message (after control commands were filtered out)."""


@dataclass(frozen=True)
class CustomerUnreachable:
    """LINE unfollow/block, or a push failed because of it."""


@dataclass(frozen=True)
class Claim:
    staff_id: int


@dataclass(frozen=True)
class Release:
    staff_id: int


@dataclass(frozen=True)
class Close:
    staff_id: int
    disposition: str
    # What staff typed (trimmed; required by options with needs_note, checked by the service).
    # May hold customer details: kept out of repr so it never reaches a log line.
    note: str | None = field(default=None, repr=False)


@dataclass(frozen=True)
class TicketTimeout:
    """Sweeper: no activity for store.ticket_timeout_minutes."""


Event = (
    RequestStaff | CustomerResume | CustomerMessage | CustomerUnreachable
    | Claim | Release | Close | TicketTimeout
)


# ---- decision -----------------------------------------------------------------------------

@dataclass(frozen=True)
class Decision:
    status: Status
    ticket_action: TicketAction | None = None
    handoff_reason: HandoffReason | None = None
    close_reason: CloseReason | None = None
    assignee_id: int | None = None
    disposition: str | None = None
    close_note: str | None = field(default=None, repr=False)  # tickets.close_note; never logged
    cancel_ai_runs: bool = False  # set ai_runs.cancelled_at; sendGuard drops late answers
    call_ai: bool = False  # worker may call the AI for this message
    reply: str | None = None  # key of the customer-facing text (texts are not specified yet)
    notify: tuple[str, ...] = ()  # web events for staff (SSE)

    @property
    def changes_state(self) -> bool:
        return self.ticket_action is not None


def decide(view: View, event: Event) -> Decision:
    s = view.status

    if isinstance(event, CustomerMessage):
        if s == "bot":
            return Decision(status=s, call_ai=True)
        if s == "waiting":
            return Decision(status=s, call_ai=True, notify=("ticket_message",))
        return Decision(status=s, notify=("ticket_message",))

    if isinstance(event, RequestStaff):
        if s != "bot":
            return Decision(status=s, reply="handoff_already_requested")
        return Decision(
            status="waiting",
            ticket_action="open",
            handoff_reason=event.reason,
            cancel_ai_runs=True,
            reply="handoff_ack",
            notify=("ticket_new",),
        )

    if isinstance(event, CustomerResume):
        if s == "bot":
            return Decision(status=s, reply="already_with_ai")
        return _close(view, "user_resumed", reply="resumed_ai", notify=("ticket_closed_by_customer",))

    if isinstance(event, TicketTimeout):
        if s == "bot":
            return Decision(status=s)
        return _close(view, "timeout", reply="ticket_timeout", notify=("ticket_timeout",))

    if isinstance(event, CustomerUnreachable):
        if s == "bot":
            return Decision(status=s)
        return Decision(status=s, ticket_action="flag_unreachable", notify=("customer_unreachable",))

    if isinstance(event, Claim):
        if s != "waiting":
            raise TicketConflict("ticket is not waiting to be claimed")
        return Decision(
            status="human",
            ticket_action="assign",
            assignee_id=event.staff_id,
            cancel_ai_runs=True,
            notify=("ticket_claimed",),
        )

    if isinstance(event, Release):
        if s != "human" or view.assignee_id != event.staff_id:
            raise TicketConflict("only the assignee can release this ticket")
        return Decision(status="waiting", ticket_action="release", notify=("ticket_released",))

    if isinstance(event, Close):
        if s == "bot":
            raise TicketConflict("ticket is already closed")
        if s == "human" and view.assignee_id != event.staff_id:
            raise TicketConflict("only the assignee can close an assigned ticket")
        if not event.disposition.strip():
            raise ValueError("close needs a disposition")
        return _close(
            view, "staff_closed", reply="ticket_closed", notify=("ticket_closed",),
            disposition=event.disposition, close_note=event.note,
        )

    raise TypeError(f"unknown event {event!r}")


def _close(
    view: View,
    reason: CloseReason,
    *,
    reply: str,
    notify: tuple[str, ...],
    disposition: str | None = None,
    close_note: str | None = None,
) -> Decision:
    # Back to bot; the repository also clears conversation_state (DESIGN §3).
    return Decision(
        status="bot",
        ticket_action="close",
        close_reason=reason,
        disposition=disposition,
        close_note=close_note,
        reply=reply,
        notify=notify,
    )
