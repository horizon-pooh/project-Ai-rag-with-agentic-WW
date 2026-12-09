"""Hide personal data in customer text before it reaches the AI or a log.

STRUCTURE_UX §9.1 #3/#9: a message is kept twice. `messages.text` (original) is shown to staff
only; `messages.text_redacted` (this function's output) is what the AI, logs and anything
leaving the system get. Redaction is lossy on purpose; never try to reverse it.

Replaced, in this order (earlier replacements cannot be re-matched by later rules):
1. e-mail addresses                                      -> [อีเมล]
2. Thai citizen IDs: 13 digits written 1-2345-67890-12-3 (spaces or dashes) always;
   13 digits in one run only when the check digit is valid,
   so an EAN-13 product barcode usually survives for product search       -> [เลขบัตร]
3. phones: exactly phone.find_phones (same rules as capture, DESIGN §5)    -> [เบอร์โทร]
4. LINE IDs after a keyword ("line id", "id line", "ไลน์ไอดี", "ไอดีไลน์", "ไลน์", "line:"):
   the handle only, the keyword stays                                     -> [ไลน์ไอดี]
5. "@handle" anywhere (with at least one letter, so "@199" prices stay)    -> [ไลน์ไอดี]
Thai digits ๐-๙ count as digits for 2 and 3; the rest of the text is left exactly as typed.

Examples
    "โทร 081-234-5678 นะคะ"            -> "โทร [เบอร์โทร] นะคะ"
    "เบอร์ (081-234-5678)"             -> "เบอร์ [เบอร์โทร]"
    "๐๘๑๒๓๔๕๖๗๘"                       -> "[เบอร์โทร]"
    "เลขบัตร 1-1017-00203-45-0"        -> "เลขบัตร [เลขบัตร]"
    "1101700203450"                    -> "[เลขบัตร]"            (check digit valid)
    "บาร์โค้ด 8851234567890"           -> unchanged             (check digit invalid)
    "ส่งมาที่ somchai.k@gmail.com"      -> "ส่งมาที่ [อีเมล]"
    "ไลน์ไอดี: somchai99"              -> "ไลน์ไอดี: [ไลน์ไอดี]"
    "Line ID somchai_99."              -> "Line ID [ไลน์ไอดี]."
    "แอด @myshop123 นะ"                -> "แอด [ไลน์ไอดี] นะ"
    "2 ชิ้น @199"                       -> unchanged
    "ซื้อออนไลน์ shopee"                 -> unchanged             ("ออนไลน์" is not a keyword)
    "รุ่น ABC-1234 ราคา 1,290"          -> unchanged
Known gaps
    - Phone misses listed in phone.py stay visible (e.g. "ขอ 2 0812345678").
    - A 13-digit ID typed in one run with a wrong check digit stays visible; about 1 in 10
      barcodes/order numbers pass the check and are hidden.
    - A LINE ID without a keyword or "@" ("แอดมาที่ somchai99") cannot be told from a
      product code and stays visible. "ไลน์ <word>" hides an ASCII word after "ไลน์".
    - Names, addresses and bank accounts are not detected.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable

from app.privacy.phone import find_phones, to_ascii_digits

PHONE = "[เบอร์โทร]"
CITIZEN_ID = "[เลขบัตร]"
EMAIL = "[อีเมล]"
LINE_ID = "[ไลน์ไอดี]"

# Starts only at the beginning of a token, so a long text without "@" is scanned once.
_EMAIL = re.compile(
    r"(?<![A-Za-z0-9._%+\-])[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}"
)
_ID_FORMATTED = re.compile(
    r"(?<![A-Za-z0-9])[0-9][ \-][0-9]{4}[ \-][0-9]{5}[ \-][0-9]{2}[ \-][0-9](?![A-Za-z0-9])"
)
_ID_PLAIN = re.compile(r"(?<![A-Za-z0-9])[0-9]{13}(?![A-Za-z0-9])")
_LINE_KEYWORD = re.compile(
    r"(?<![A-Za-z])"
    r"(?P<kw>line\s*id|id\s*line|ไลน์\s*ไอดี|ไอดี\s*ไลน์"
    r"|(?<!ออน)(?<!เดด)(?<!ไทม์)(?<!ไกด์)ไลน์"  # not online/deadline/timeline/guideline
    r"|line(?=\s*[:：=]))"  # English "line" only with ":" (product lines, "line up"...)
    r"\s*[:：=]?\s*"
    r"(?P<handle>@?[A-Za-z0-9][A-Za-z0-9._\-]*+)",
    re.IGNORECASE,
)
_AT_HANDLE = re.compile(r"(?<![A-Za-z0-9._%+\-])@[A-Za-z0-9][A-Za-z0-9._\-]*+")
_LETTER = re.compile(r"[A-Za-z]")


def _valid_citizen_id(digits: str) -> bool:
    """Thai citizen ID check digit: weights 13..2 over the first 12 digits, mod 11."""
    total = sum(int(d) * w for d, w in zip(digits[:12], range(13, 1, -1)))
    return (11 - total % 11) % 10 == int(digits[12])


def _replace_spans(text: str, spans: Iterable[tuple[int, int]], placeholder: str) -> str:
    out: list[str] = []
    pos = 0
    for start, end in spans:
        out.append(text[pos:start])
        out.append(placeholder)
        pos = end
    out.append(text[pos:])
    return "".join(out)


def _citizen_ids(text: str) -> str:
    # Matched on the ASCII-digit copy; the translation is one-to-one so spans fit the original.
    formatted = [m.span() for m in _ID_FORMATTED.finditer(to_ascii_digits(text))]
    text = _replace_spans(text, formatted, CITIZEN_ID)
    plain = [m.span() for m in _ID_PLAIN.finditer(to_ascii_digits(text)) if _valid_citizen_id(m.group())]
    return _replace_spans(text, plain, CITIZEN_ID)


def _phones(text: str) -> str:
    return _replace_spans(text, ((m.start, m.end) for m in find_phones(text)), PHONE)


def _handle_parts(handle: str) -> tuple[str, str]:
    """'@somchai99.' -> ('somchai99', '.'): the ID itself, and sentence punctuation to keep."""
    body = handle.rstrip(".-")
    return body.lstrip("@"), handle[len(body):]


def _line_keyword(m: re.Match[str]) -> str:
    core, trailing = _handle_parts(m.group("handle"))
    kw = m.group("kw").lower()
    explicit = "id" in kw or "ไอดี" in kw
    if len(core) < 4 or not (explicit or _LETTER.search(core)):
        return m.group()
    return m.group()[: m.start("handle") - m.start()] + LINE_ID + trailing


def _at_handle(m: re.Match[str]) -> str:
    core, trailing = _handle_parts(m.group())
    if len(core) < 3 or not _LETTER.search(core):
        return m.group()
    return LINE_ID + trailing


_STEPS: tuple[Callable[[str], str], ...] = (
    lambda t: _EMAIL.sub(EMAIL, t),
    _citizen_ids,
    _phones,
    lambda t: _LINE_KEYWORD.sub(_line_keyword, t),
    lambda t: _AT_HANDLE.sub(_at_handle, t),
)


def redact(text: str) -> str:
    """Customer text with phones, citizen IDs, e-mails and LINE IDs replaced by placeholders."""
    for step in _STEPS:
        text = step(text)
    return text
