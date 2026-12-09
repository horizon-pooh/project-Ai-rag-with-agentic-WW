"""Turn the AI's markdown answer into what LINE can show.

The AI service (any OpenAI-compatible endpoint, e.g. a RAG / agent that searches products) returns
the products as markdown in `content`, never as structured data, so they are parsed here.
Formats it understands:

    **ตู้เย็น 2 ประตู SAMSUNG RT35 ...** (SKU: 1233787)
    ![alt](https://shop.example.com/images/1233787.jpg)
    ราคา: 14,990.00 บาท
    ลิงก์: https://shop.example.com/p/1233787

    ### 1. เก้าอี้ไม้สัก SPRING CROSS สี NATURAL WOOD
    - แบรนด์: SPRING
    - ราคาโปรโมชัน: ฿1,190
    - ราคาปกติ: ฿2,590
    - รหัสสินค้า: 1111283
    - ช่องทางจำหน่าย: จำหน่ายที่สาขา
    - ลิงก์สินค้า: [ดูรายละเอียดสินค้า](https://shop.example.com/p/1111283)

    ### 1. พัดลมตั้งพื้น 16 นิ้ว HATARI P16M1 สีขาว
    ![Product Image](https://shop.example.com/images/1253778.jpg)
    **แบรนด์:** HATARI | **รหัสสินค้า:** `1253778` | **ราคา:** ~~฿2,890~~ **฿1,790**
    **รายละเอียดสเปกสินค้า:**          <- a bold label ending in ":" belongs to the product above
    - **ขนาดใบพัด:** 16 นิ้ว            <- "label: value" bullets go into the card's description
    > 🔗 **สั่งซื้อ / ดูรายละเอียดเพิ่มเติม:** [คลิกเพื่อดูสินค้า](https://shop.example.com/p/1253778)

    **คำถามแนะนำ**                     <- the bullets under it become Quick Reply buttons
    - ตัวไหนประหยัดไฟกว่ากัน

A heading without a number ("## รายการสินค้า") is a group title, not a product; a bold label
ending in ":" without a SKU ("**แบรนด์:**", "**รายละเอียดสเปกสินค้า:**") is not a product either.
Fields on one line split by " | " are read one by one. The last product may be cut off (max
tokens): a product without a name + (SKU, image or link) is skipped.

Prices on a card come only from these lines (STRUCTURE_UX §9 #8: the price is never text the
bot made up); links are rebuilt from the SKU and only links/images on SHOP_HOST are used.

Env (both optional, read at call time):
    SHOP_HOST              e.g. shop.example.com: https links/images on it or its subdomains are
                           shown; unset = no image and no button on any card
    SHOP_PRODUCT_URL_BASE  e.g. https://shop.example.com/p/ : the product link = this + SKU;
                           unset = the link the AI wrote (when it is on SHOP_HOST)
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from urllib.parse import urlsplit


def _shop_host() -> str:
    return os.environ.get("SHOP_HOST", "").strip().lower()


def _product_url_base() -> str:
    return os.environ.get("SHOP_PRODUCT_URL_BASE", "").strip()


_HEADER = re.compile(r"^\s*\*\*(.+?)\*\*\s*(?:\(SKU:\s*([\w-]+)\))?")
_MD_HEADING = re.compile(r"^\s*#{1,6}\s*(?:\*\*)?\s*(\d+[.)]\s*.+?)\s*(?:\*\*)?\s*(?:\(SKU:\s*([\w-]+)\))?\s*$")
_ANY_HEADING = re.compile(r"^\s*#{1,6}\s")
# "1. เก้าอี้สุขภาพ MODERNFORM ..." with no "###"/"**": the AI copies the plain history (2026-11-23).
# Only a product when SKU, image or link follow (flush); "1. แรงบิด: 50 Nm" is a field, not a name.
_PLAIN_ITEM = re.compile(r"^\s*\d{1,2}[.)]\s+(\S.*?)\s*$")
_LABELED = re.compile(r"^[^:]{1,40}:\s*\S")
_SUGGESTION_HEADING = re.compile(
    r"^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*(?:คำถาม(?:ที่)?แนะนำ|คำถามที่เกี่ยวข้อง|คำถามที่(?:คุณ|ลูกค้า)?อาจสนใจ|ถามต่อ)[^\n]{0,30}$"
)
_SUGGESTION_ITEM = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s+(.+)$")
SUGGESTION_MAX = 300  # LINE message action text
_IMAGE = re.compile(r"!\[[^\]]*\]\((https?://[^\s)]+)\)")
_PRICE = re.compile(r"ราคา([^:\n]{0,20}):\s*(?:\*\*)?\s*(?:฿|THB)?\s*([\d,]+(?:\.\d+)?)", re.IGNORECASE)
_PROMO_LABEL = re.compile(r"โปร")
_NORMAL_LABEL = re.compile(r"ปกติ|เต็ม")
_SPEC = re.compile(r"(?:สเปก|รายละเอียด|จุดเด่น):\s*(.+)")
# "- ขนาดใบพัด: 16 นิ้ว" under a product (markdown already removed): one line of its description
_SPEC_ITEM = re.compile(r"^\s*[-*•]\s+([^:\n]{1,40}?)\s*:\s*(.+)$")
SPEC_LINES_MAX = 8  # chosen 2026-11-23 to keep the card short; the card also cuts at DESCRIPTION_MAX
# "ราคา: ~~฿2,890~~ ฿1,790": struck-out normal price, then the price paid
_STRUCK_PRICE = re.compile(
    r"~~\s*(?:฿|THB)?\s*([\d,]+(?:\.\d+)?)\s*(?:บาท)?\s*~~\s*(?:฿|THB)?\s*([\d,]+(?:\.\d+)?)", re.IGNORECASE
)
_FIELD_SPLIT = re.compile(r"\s+\|\s+")
_IMAGE_SKU = re.compile(r"/ARTICLE_IMAGE/\d+/\d+/(\d{4,})/")
_LINK = re.compile(r"ลิงก์:\s*(https?://\S+)")
_MD_LINK = re.compile(r"(?<!!)\[[^\]]*\]\((https?://[^\s)]+)\)")
_ARTICLE = re.compile(r"(?:ArticleId|Article|SKU|รหัสสินค้า)\s*:\s*([\w-]+)", re.IGNORECASE)
_LIST_NUMBER = re.compile(r"^\d+[.)]\s*")
_BRAND = re.compile(r"(?:แบรนด์|ยี่ห้อ|brand)\s*[:=]\s*(.+)", re.IGNORECASE)
_CATEGORY = re.compile(r"(?:หมวด(?:หมู่)?สินค้า|ประเภทสินค้า|หมวดหมู่|category)\s*[:=]\s*(.+)", re.IGNORECASE)
_CHANNEL = re.compile(r"ช่องทาง(?:การ)?จำหน่าย\s*[:=]\s*(.+)")
_CHANNEL_ONLINE = re.compile(r"ออนไลน์|online", re.IGNORECASE)
_CHANNEL_BRANCH = re.compile(r"สาขา|หน้าร้าน|store|branch", re.IGNORECASE)
_SKU = re.compile(r"^\d{4,}$")
_NO_DATA = re.compile(r"^(?:ไม่มีข้อมูล(?:เพิ่มเติม|ราคา)?|ไม่ระบุ|-|–|n/?a|none|null)$", re.IGNORECASE)


@dataclass
class Product:
    name: str
    sku: str = ""
    price: float | None = None  # what the customer pays (the promo price when there is one)
    normal_price: float | None = None  # only with a real promo (struck through on the card)
    description: str = ""
    brand: str = ""
    category: str = ""
    image_url: str = ""  # https on SHOP_HOST only, else ""
    product_url: str = ""  # https on SHOP_HOST only, else ""
    sale_online: bool | None = None  # None = not said = treated as online
    specs: list[str] = field(default_factory=list)  # "label: value" bullets, joined into description


def _clean(raw: str | None) -> str:
    value = (raw or "").replace("**", "").strip()
    return "" if _NO_DATA.match(value) else value


def _price(raw: str) -> float | None:
    try:
        value = float(raw.replace(",", ""))
    except ValueError:
        return None
    return value if value > 0 else None


def _trusted(url: str) -> str:
    """The URL when it is https on SHOP_HOST; otherwise "" (no button / no image)."""
    trusted = _shop_host()
    if not trusted:
        return ""
    try:
        parts = urlsplit(url)
    except ValueError:
        return ""
    host = (parts.hostname or "").lower()
    if parts.scheme == "https" and (host == trusted or host.endswith("." + trusted)):
        return url
    return ""


def _match_header(line: str) -> tuple[str, str] | None:
    m = _HEADER.match(line) or _MD_HEADING.match(line)
    if not m:
        return _plain_header(line)
    name = _LIST_NUMBER.sub("", _clean(m.group(1))).strip()
    if not m.group(2) and name.endswith(":"):
        return None  # "**แบรนด์:**", "**รายละเอียดสเปกสินค้า:**": a label inside the product above
    return name, m.group(2) or ""


def _plain_header(line: str) -> tuple[str, str] | None:
    """A plain numbered line taken as a product name (kept only with SKU, image or link)."""
    m = _PLAIN_ITEM.match(line)
    if not m:
        return None
    name = _clean(m.group(1))
    if not name or name.endswith(":") or _LABELED.match(name) or "http" in name:
        return None
    return name, ""


def parse_products(content: str) -> list[Product]:
    products: list[Product] = []
    current: Product | None = None
    promo_seen = False

    def flush() -> None:
        nonlocal current
        if current and current.name and (_SKU.match(current.sku) or current.image_url or current.product_url):
            products.append(current)
        current = None

    for line in (content or "").split("\n"):
        if _SUGGESTION_HEADING.match(line):
            break  # suggestions always come last
        if _RULE_LINE.match(line) or _TABLE_LINE.match(line):
            flush()  # "---" ends a product; after the last one come the table and the advice (AO)
            continue
        header = _match_header(line)
        if header is None and _ANY_HEADING.match(line):
            flush()  # a group title, not a product
            continue
        if header is not None:
            flush()
            current = Product(name=header[0], sku=header[1])
            promo_seen = False
            continue
        if current is None:
            continue

        # bold and code marks off; "แบรนด์: X | รหัสสินค้า: Y | ราคา: Z" read field by field
        for part in _FIELD_SPLIT.split(line.replace("**", "").replace("`", "")):
            promo_seen = _read_field(current, part, promo_seen)
    flush()

    for p in products:
        if not _SKU.match(p.sku) and (m := _IMAGE_SKU.search(p.image_url)):
            p.sku = m.group(1)  # some shops' image paths carry the SKU
        # The link is rebuilt from the SKU (the typed one may be cut or wrong); never the image.
        base = _product_url_base()
        p.product_url = base + p.sku if base and _SKU.match(p.sku) else _trusted(p.product_url)
        if p.product_url and p.product_url == p.image_url:
            p.product_url = ""
        p.image_url = _trusted(p.image_url)
        if p.price is None and p.normal_price is not None:
            p.price, p.normal_price = p.normal_price, None
        if p.normal_price is not None and p.price is not None and p.normal_price <= p.price:
            p.normal_price = None  # not a real promo
        if p.specs:  # the spec bullets go on the same card, under the description (if any)
            p.description = "\n".join(([p.description] if p.description else []) + p.specs[:SPEC_LINES_MAX])
        if not p.description:
            p.description = p.name
    return products


def _read_field(current: Product, part: str, promo_seen: bool) -> bool:
    """Read one field of the product being parsed; returns the new `promo_seen`."""
    if m := _IMAGE.search(part):
        current.image_url = m.group(1)
    elif "ราคา" in part and (m := _STRUCK_PRICE.search(part)):
        normal, paid = _price(m.group(1)), _price(m.group(2))
        if current.normal_price is None:
            current.normal_price = normal
        if not promo_seen and paid is not None:
            current.price, promo_seen = paid, True
    elif m := _PRICE.search(part):
        label, value = m.group(1), _price(m.group(2))
        if _PROMO_LABEL.search(label):
            if not promo_seen and value is not None:
                current.price, promo_seen = value, True
        elif _NORMAL_LABEL.search(label):
            if current.normal_price is None:
                current.normal_price = value
        elif current.price is None:
            current.price = value
    elif m := _CHANNEL.search(part):
        value = m.group(1)
        if _CHANNEL_ONLINE.search(value):
            current.sale_online = True
        elif _CHANNEL_BRANCH.search(value):
            current.sale_online = False
    elif m := _SPEC.search(part):
        current.description = _clean(m.group(1))
    elif m := _BRAND.search(part):
        current.brand = _clean(m.group(1))
    elif m := _CATEGORY.search(part):
        current.category = _clean(m.group(1))
    elif m := (_LINK.search(part) or _MD_LINK.search(part)):
        current.product_url = m.group(1)
    elif m := _ARTICLE.search(part):
        if not current.sku:
            current.sku = m.group(1)
    elif "http" not in part and (m := _SPEC_ITEM.match(part)):
        label, value = _clean(m.group(1)), _clean(m.group(2))
        if label and value:
            current.specs.append(f"{label}: {value}")
    return promo_seen


@dataclass
class CompareTable:
    """A spec comparison the AI wrote as a markdown table (docs/TEST_CASES.md CT, 2026-12-01).

    The shape a "compare" answer takes (TV, screwdriver, drill, fridge examples):

        | หัวข้อเปรียบเทียบ | SAMSUNG (QA55QN80HAKXXT) | SONY (K-55XR50) | XIAOMI (S PRO MINI LED) |
        | :--- | :--- | :--- | :--- |
        | **เทคโนโลยีจอภาพ** | NEO QLED | MINI LED | MINI LED |
        | **ราคาปัจจุบัน** | **฿32,990** | **฿38,090** | **฿25,990** |

    Price rows are dropped: the card's prices come from the products' price lines only
    (STRUCTURE_UX §9 #8). The other values are shown as the AI wrote them, under a note
    (user's choice ค, 2026-12-01).
    """

    headers: list[str]  # one per product column, the AI's text
    rows: list[tuple[str, list[str]]]  # (spec label, one value per column)


_TABLE_LINE = re.compile(r"^\s*\|.*\|\s*$")
_TABLE_RULE = re.compile(r"^\s*\|[\s:|-]*-{3,}[\s:|-]*$")  # "| :--- | :---: |"
_RULE_LINE = re.compile(r"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$")
# top-left cell of a table written one row per product (CT-17..21, 2026-12-01)
_PRODUCT_CORNER = re.compile(r"^(?:รุ่น|สินค้า|ชื่อสินค้า|แบรนด์|ยี่ห้อ|model|product|brand)", re.IGNORECASE)
NO_VALUE = "-"


def _cell(raw: str) -> str:
    value = re.sub(r"\*\*|`|~~", "", raw).strip()
    return NO_VALUE if not value or value == "ไม่ระบุ" or _NO_DATA.match(value) else value


def _table_span(lines: list[str]) -> tuple[int, int] | None:
    """[start, end) of the first markdown table: header row, rule row, at least one data row."""
    for i in range(len(lines) - 2):
        if _TABLE_LINE.match(lines[i]) and _TABLE_RULE.match(lines[i + 1]) and _TABLE_LINE.match(lines[i + 2]):
            end = i + 2
            while end < len(lines) and _TABLE_LINE.match(lines[end]):
                end += 1
            return i, end
    return None


def _cells(line: str) -> list[str]:
    return [c.strip() for c in line.strip().strip("|").split("|")]


def _pad(values: list[str], n: int) -> list[str]:
    return values[:n] + [NO_VALUE] * (n - len(values))


def parse_table(content: str) -> CompareTable | None:
    """The comparison table, or None (no table, or not one row label + at least 2 product columns).

    The AI may also write it the other way round, one row per product (bot message 38480,
    2026-12-01: "| รุ่นสินค้า | การแสดงผล | ขนาด | วัสดุหลัก | ราคาโปรโมชั่น | จุดเด่น |").
    A top-left cell naming the products (_PRODUCT_CORNER) means that: the table is turned to
    one column per product first, so a price column becomes a price row and is dropped too.
    """
    lines = (content or "").split("\n")
    span = _table_span(lines)
    if span is None:
        return None
    start, end = span
    top = [_cell(c) for c in _cells(lines[start])]
    body = [[_cell(c) for c in _cells(line)] for line in lines[start + 2:end]]
    if _PRODUCT_CORNER.match(top[0]):  # one row per product: turn it
        body = [r for r in body if r[0] != NO_VALUE]
        headers = [r[0] for r in body]
        pairs = [(label, [_pad(r[1:], len(top) - 1)[j] for r in body]) for j, label in enumerate(top[1:])]
    else:
        headers = top[1:]
        pairs = [(r[0], _pad(r[1:], len(headers))) for r in body]
    if len(headers) < 2:
        return None
    rows = [(label, values) for label, values in pairs if label != NO_VALUE and "ราคา" not in label]
    return CompareTable(headers=headers, rows=rows) if rows else None


def after_table(content: str) -> str:
    """Plain text after the comparison table (the AI's advice), "" when a product follows it."""
    lines = (content or "").split("\n")
    span = _table_span(lines)
    if span is None:
        return ""
    rest = lines[span[1]:]
    if any(_match_header(line) for line in rest):
        return ""  # a product after the table: its markdown must not go out as text
    return to_plain_text("\n".join(line for line in rest if not _RULE_LINE.match(line)))


def after_products(content: str) -> str:
    """Plain text after the last product (AO, 2026-12-01): the AI's advice and closing question,
    without a table. It used to land on the last product card as spec lines ("- **คุ้มค่า:** ...")."""
    lines = (content or "").split("\n")
    last = max((i for i, line in enumerate(lines) if _match_header(line)), default=None)
    if last is None:
        return ""
    end = next((i for i in range(last + 1, len(lines))
                if _RULE_LINE.match(lines[i]) or _TABLE_LINE.match(lines[i])), None)
    if end is None:
        return ""  # nothing marks where the last product ends
    rest = [line for line in lines[end:] if not _RULE_LINE.match(line)]
    return to_plain_text(drop_tables("\n".join(rest)))


# The customer asked to compare (CT-23..25). The AI may also end a product list with a table
# when the history holds one; that table alone must not make a comparison card.
_COMPARE_ASK = re.compile(r"เทียบ|ต่างกัน|แตกต่าง|ดีกว่า|คุ้มกว่า|\bvs\b|\bversus\b|\bcompare", re.IGNORECASE)


def asks_compare(text: str) -> bool:
    return bool(_COMPARE_ASK.search(text or ""))


def drop_tables(text: str) -> str:
    """The text without its table lines and a "ตาราง..." title right above a table (CT-26): an old
    answer sent back to the AI with its table makes the AI add a table to every later answer."""
    kept: list[str] = []
    for line in (text or "").split("\n"):
        if _TABLE_LINE.match(line) or _TABLE_RULE.match(line):
            while kept and not kept[-1].strip():
                kept.pop()
            if kept and "ตาราง" in kept[-1] and len(kept[-1].strip()) <= 40:
                kept.pop()
            continue
        kept.append(line)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(kept)).strip()


def to_plain_text(content: str) -> str:
    """LINE shows markdown as typed: strip it."""
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", content or "")
    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r"\1 \2", text)
    text = re.sub(r"\*\*(.+?)\*\*", r"\1", text)
    text = re.sub(r"(^|\s)\*(?!\s)(.+?)\*", r"\1\2", text)
    text = re.sub(r"^#{1,6}\s*", "", text, flags=re.MULTILINE)
    text = re.sub(r"^\s*[-*]\s+", "• ", text, flags=re.MULTILINE)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def intro_of(content: str, fallback: str = "รายการสินค้าที่แนะนำค่ะ", *, stop_at_table: bool = False) -> str:
    """The text before the first product (the cards already show the list); with `stop_at_table`
    also before the comparison table (it goes on its own card)."""
    intro: list[str] = []
    for line in (content or "").split("\n"):
        if _match_header(line) or (stop_at_table and _TABLE_LINE.match(line)):
            break
        if _ANY_HEADING.match(line) or (stop_at_table and _RULE_LINE.match(line)):
            continue
        intro.append(line)
    return to_plain_text("\n".join(intro)) or fallback


def split_suggestions(content: str) -> tuple[str, list[str]]:
    """(content without the suggested-questions block, the questions)."""
    lines = (content or "").split("\n")
    at = next((i for i, line in enumerate(lines) if _SUGGESTION_HEADING.match(line)), None)
    if at is None:
        return content or "", []
    suggestions: list[str] = []
    for line in lines[at + 1:]:
        if not line.strip():
            if suggestions:
                break
            continue
        m = _SUGGESTION_ITEM.match(line)
        if not m:
            break
        text = _clean(m.group(1)).strip("\"“”").strip()
        if text and text not in suggestions:
            suggestions.append(text[:SUGGESTION_MAX])
    return "\n".join(lines[:at]).strip(), suggestions
