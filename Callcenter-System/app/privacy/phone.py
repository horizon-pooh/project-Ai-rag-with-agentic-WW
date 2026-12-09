"""Thai phone numbers: find them in customer text, normalize a search box entry, mask for display.

DESIGN §5: the phone is taken from the customer's text BEFORE redaction and stored three ways
(`line_customer.mobile_masked` plain, `mobile_enc` sealed, `mobile_hash` for exact search). redact.py uses the
same detection (`find_phones`) so what is captured here is exactly what the AI never sees.

Rules
- Thai digits ๐-๙ count as 0-9 (translated one-to-one, so text positions do not move).
- A "run" = digit groups joined by short separators: up to 2 spaces, one "." "-" or "–",
  and "(" ")" (e.g. "(02) 123 4567", "+66 (0)81-234-5678"). A leading "+" or "(" belongs to the run.
- A run glued to an ASCII letter or digit on either side is ignored ("HP0812345678",
  "0812345678kub"); Thai letters may touch it ("โทร0812345678ค่ะ" is found).
- Valid number, after the prefix rule: mobile 10 digits 06/08/09, landline 9 digits
  02/03/04/05/07 (06 has no landline area code, so a 9-digit 06... is a typo, not a phone).
  Prefix rule: "66..." -> "0...", "660..." -> "0..." (from +66 or +66 (0)).
- The whole run must be split, at group boundaries only, into valid numbers with nothing left
  over. A longer number that merely contains a phone-shaped piece (citizen ID, order number,
  date + time) therefore yields nothing, and two phones separated by a space both count.

Examples (extract_phones)
    "โทร 081-234-5678 ค่ะ"            -> ["0812345678"]
    "๐๘๑ ๒๓๔ ๕๖๗๘"                   -> ["0812345678"]
    "+66 81 234 5678"                 -> ["0812345678"]
    "(+66) 81-234-5678"               -> ["0812345678"]
    "+66(0)81.234.5678"               -> ["0812345678"]
    "(02) 123 4567 ต่อ 105"           -> ["021234567"]
    "0812345678 0898765432"           -> ["0812345678", "0898765432"]
    "081-234-5678 หรือ 0812345678"    -> ["0812345678"]          (deduplicated)
    "1-2345-67890-12-3"               -> []                      (citizen ID)
    "ออเดอร์ 202611050812345678"      -> []                      (one long digit run)
    "05-11-2026 09.30"                -> []                      (date + time)
    "HP0812345678"                    -> []                      (glued to letters)
    "ราคา 1,290.50 บาท"               -> []
Known misses / false hits
    "ขอ 2 0812345678"   -> []   the stray "2" joins the run and cannot be covered (miss)
    "Tel0812345678"     -> []   glued to ASCII letters (miss; "โทร0812345678" works)
    "ราคา 990. 0812345678" -> [] "." + space joins the price (miss)
    a 10-digit bank account or order number starting 06/08/09, or a 9-digit number starting
    02-05/07, is taken as a phone (false hit; nothing in the text can tell them apart).

Examples (normalize_phone / mask_phone)
    normalize_phone("081-234-5678")    -> "0812345678"
    normalize_phone("+66 81 234 5678") -> "0812345678"
    normalize_phone("๐๒ ๑๒๓ ๔๕๖๗")     -> "021234567"
    normalize_phone("สมชาย")           -> None
    normalize_phone("12345")           -> None
    mask_phone("0651234567")           -> "065-xxx-xxxx"
    mask_phone("021234567")            -> "021-xxx-xxx"
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

_THAI_DIGITS = str.maketrans("๐๑๒๓๔๕๖๗๘๙", "0123456789")

# [0-9], not \d: \d also matches other scripts' digits that the translation does not cover.
_RUN = re.compile(
    r"(?<![A-Za-z0-9])"  # not the tail of a word or of a longer number
    r"(?:\(\+?|\+)?"  # "(" "(+" "+" before the first group
    r"[0-9]++"
    r"(?:\)?[ \t ]{0,2}[.\-–]?[ \t ]{0,2}\(?[0-9]++)*+"  # possessive: no backtracking
    r"(?![A-Za-z0-9])"
)
_GROUP = re.compile(r"[0-9]+")
_LOCAL = re.compile(r"0[689][0-9]{8}|0[2-57][0-9]{7}")
_SEARCH_CHARS = re.compile(r"[0-9 \t .\-–()+]+")
_MAX_DIGITS = 12  # "66" + "0" + 9 digits ("+66 (0)81 234 5678")


@dataclass(frozen=True)
class PhoneMatch:
    """One phone found in text: [start, end) in the ORIGINAL string, normalized digits."""

    start: int
    end: int
    digits: str = field(repr=False)  # keep phones out of logs that print the match


def to_ascii_digits(text: str) -> str:
    """Thai digits -> 0-9, one character for one, so indexes stay valid for the original."""
    return text.translate(_THAI_DIGITS)


def _as_phone(digits: str) -> str | None:
    if digits.startswith("660"):
        digits = digits[2:]
    elif digits.startswith("66"):
        digits = "0" + digits[2:]
    return digits if _LOCAL.fullmatch(digits) else None


def _cover(groups: list[str]) -> list[tuple[int, int, str]]:
    """Split the whole run into valid phones at group boundaries: (first, last, digits) each.

    Dynamic programming from the right end, so a long run costs O(groups x 12), not exponential.
    Returns [] when the run cannot be covered completely.
    """
    n = len(groups)
    tail: list[list[tuple[int, int, str]] | None] = [None] * n + [[]]
    for i in range(n - 1, -1, -1):
        digits = ""
        for j in range(i, n):
            digits += groups[j]
            if len(digits) > _MAX_DIGITS:
                break
            phone = _as_phone(digits)
            rest = tail[j + 1]
            if phone and rest is not None:
                tail[i] = [(i, j, phone), *rest]
                break
    return tail[0] or []


def find_phones(text: str) -> list[PhoneMatch]:
    """Every phone in `text` with its position (redact.py replaces these spans)."""
    ascii_text = to_ascii_digits(text)
    found: list[PhoneMatch] = []
    for run in _RUN.finditer(ascii_text):
        groups = list(_GROUP.finditer(ascii_text, run.start(), run.end()))
        for first, last, digits in _cover([g.group() for g in groups]):
            start = run.start() if first == 0 else groups[first].start()
            end = groups[last].end()
            # "(081-234-5678)": take the closing bracket too so redaction leaves no stray ")".
            if last == len(groups) - 1:
                opened = run.group().count("(") - run.group().count(")")
                if opened > 0 and ascii_text.startswith(")", end):
                    end += 1
            found.append(PhoneMatch(start, end, digits))
    return found


def extract_phones(text: str) -> list[str]:
    """Normalized phones in order of appearance, each once."""
    return list(dict.fromkeys(m.digits for m in find_phones(text)))


def normalize_phone(text: str) -> str | None:
    """A phone typed into the staff search box -> digits, or None if it is not one phone.

    Only digits and separators are allowed, so a name search ("สมชาย 081") is never
    mistaken for a phone search.
    """
    candidate = to_ascii_digits(text).strip()
    if not candidate or not _SEARCH_CHARS.fullmatch(candidate):
        return None
    return _as_phone(re.sub(r"[^0-9]", "", candidate))


def mask_phone(digits: str) -> str:
    """Display form for staff (DESIGN §5): first 3 digits kept, mobile 065-xxx-xxxx, landline 021-xxx-xxx."""
    if not _LOCAL.fullmatch(digits):
        raise ValueError("mask_phone expects a normalized Thai phone (9 or 10 digits)")
    rest = "xxx-xxxx" if len(digits) == 10 else "xxx-xxx"
    return f"{digits[:3]}-{rest}"
