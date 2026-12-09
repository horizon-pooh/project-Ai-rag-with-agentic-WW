"""store.business_hours: is the store open now, and how to tell the customer when it opens.

Pure logic, no database. The JSON shape was not specified anywhere, so this module defines it:

    {"mon": ["08:00", "20:00"], "tue": ["08:00", "20:00"], ..., "sun": ["10:00", "18:00"]}

A day that is missing (or null) is closed. NULL business_hours = always open (owner's rule).
A malformed value is treated as always open and logged by the caller: telling a customer
"we are closed" by mistake is worse than promising a reply that comes a little later.

Times are Thai time. Asia/Bangkok has no daylight saving, so a fixed UTC+7 offset is used
(zoneinfo needs the tzdata package on Windows, which is not installed).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from typing import Any

THAI_TZ = timezone(timedelta(hours=7))
DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")  # datetime.weekday() order
_DAY_TH = ("จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส.", "อา.")


class BadBusinessHours(ValueError):
    """business_hours is not in the shape above."""


@dataclass(frozen=True)
class Hours:
    days: tuple[tuple[time, time] | None, ...]  # 7 entries, Monday first; None = closed

    def is_open(self, at: datetime) -> bool:
        local = at.astimezone(THAI_TZ)
        span = self.days[local.weekday()]
        if span is None:
            return False
        start, end = span
        now = local.time()
        if start <= end:
            return start <= now < end
        return now >= start or now < end  # past midnight, e.g. 20:00-02:00

    def describe(self) -> str:
        """Thai summary for the customer, consecutive days with the same hours grouped:
        "จ.-ศ. 08:00-20:00, ส.-อา. 10:00-18:00"."""
        parts: list[str] = []
        i = 0
        while i < 7:
            span = self.days[i]
            j = i
            while j + 1 < 7 and self.days[j + 1] == span:
                j += 1
            if span is not None:
                label = _DAY_TH[i] if i == j else f"{_DAY_TH[i]}-{_DAY_TH[j]}"
                parts.append(f"{label} {span[0]:%H:%M}-{span[1]:%H:%M}")
            i = j + 1
        return ", ".join(parts)


def _parse_time(value: Any) -> time:
    if not isinstance(value, str):
        raise BadBusinessHours("time must be a string HH:MM")
    try:
        hour, minute = value.split(":")
        if value == "24:00":
            return time(23, 59, 59)
        return time(int(hour), int(minute))
    except ValueError:
        raise BadBusinessHours("time must be HH:MM") from None


def parse(value: Any) -> Hours | None:
    """None = always open (business_hours IS NULL). Raises BadBusinessHours on a bad shape."""
    if value is None:
        return None
    if not isinstance(value, dict):
        raise BadBusinessHours("business_hours must be an object")
    unknown = set(value) - set(DAYS)
    if unknown:
        raise BadBusinessHours("unknown day key")
    days: list[tuple[time, time] | None] = []
    for day in DAYS:
        span = value.get(day)
        if span is None:
            days.append(None)
            continue
        if not isinstance(span, list) or len(span) != 2:
            raise BadBusinessHours("a day must be [open, close]")
        days.append((_parse_time(span[0]), _parse_time(span[1])))
    return Hours(tuple(days))
