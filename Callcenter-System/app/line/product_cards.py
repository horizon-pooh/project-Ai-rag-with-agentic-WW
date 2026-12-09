"""Product carousel (LINE Flex) from parsed products.

One bubble per product: coloured header (BRAND_NAME), image (when it is on SHOP_HOST), name, price
(promo price + struck-out normal price), description, button "สั่งซื้อ" to the product page.
A product sold only at the branch gets a note instead of the button; an empty `uri` would make
LINE refuse the whole message (400).
"""

from __future__ import annotations

import json
from typing import Any

from app.ai.answer_format import NO_VALUE, CompareTable, Product

CAROUSEL_MAX = 10  # our own limit (DESIGN §9); LINE allows 12; the comparison card counts
# Comparison card (docs/TEST_CASES.md CT, 2026-12-01): a mega bubble fits 3 product columns.
# LINE refuses a carousel that mixes bubble sizes, so it is "mega" like the product cards.
COMPARE_COLUMNS_MAX = 3
COMPARE_ROWS_MAX = 8  # spec rows, the price row not counted
COMPARE_CELL_MAX = 40
COMPARE_LABEL_FLEX, COMPARE_CELL_FLEX = 4, 5
COMPARE_STRIPE = "#F0FAF8"
COMPARE_TITLE = "เปรียบเทียบสินค้า"
COMPARE_NOTE = "ข้อมูลเบื้องต้น โปรดตรวจสอบกับพนักงาน"  # user's choice ค, 2026-12-01
COMPARE_SWIPE = "ปัดขวาเพื่อดูรายละเอียดแต่ละตัว →"
# Compare buttons after a product list (CQ, Quick Reply, 2026-12-01): on the carousel itself, no
# "ต้องการเปรียบเทียบสินค้าไหมคะ" text (user: "เอาออกเลย ไม่ต้องพิม")
COMPARE_ASK_TEXT_MAX = 300  # LINE: message action text
FLEX_MAX_BYTES = 50 * 1024  # LINE refuses a bigger carousel
NAME_MAX = 150
DESCRIPTION_MAX = 500
CATEGORY_MAX = 24
QUICK_REPLY_MAX = 13
QUICK_LABEL_MAX = 20

BRAND = {
    "primary": "#0F766E",  # teal: header + button
    "accent": "#E30613",  # red: the price only
    "header_text": "#FFFFFF",
    "header_sub": "#CCF0EC",
    "title": "#1A1A1A",
    "body": "#6B6B6B",
    "muted": "#9AA0A6",
    "hairline": "#E6E6E6",
    "card": "#FFFFFF",
}
NORMAL_PRICE_COLOR = "#999999"
BRAND_NAME = "AI Shop Assistant"  # header text on every card; change to your shop's name
TAGLINE = "สินค้าแนะนำ"
NO_PRICE = "ไม่มีข้อมูลราคา"
BRANCH_ONLY = "มีจำหน่ายเฉพาะที่สาขา"
NO_LINK = "สอบถามรายละเอียดเพิ่มเติมทางแชทได้ค่ะ"


def _cut(value: str, limit: int) -> str:
    return value if len(value) <= limit else value[: limit - 3] + "..."


def _baht(value: float) -> str:
    return f"฿{value:,.0f}" if float(value).is_integer() else f"฿{value:,.2f}"


def _price_row(p: Product) -> dict[str, Any]:
    if p.price is None:
        return {"type": "text", "text": NO_PRICE, "size": "sm", "color": BRAND["muted"]}
    if p.normal_price is None:
        return {"type": "text", "text": _baht(p.price), "color": BRAND["accent"], "weight": "bold", "size": "xl"}
    return {
        "type": "box", "layout": "baseline", "spacing": "sm",
        "contents": [
            {"type": "text", "text": _baht(p.price), "color": BRAND["accent"], "weight": "bold", "size": "xl",
             "flex": 0},
            {"type": "text", "text": _baht(p.normal_price), "color": NORMAL_PRICE_COLOR, "size": "sm",
             "decoration": "line-through", "flex": 0},
        ],
    }


def _note(text: str) -> dict[str, Any]:
    return {"type": "text", "text": text, "size": "sm", "color": BRAND["muted"], "align": "center", "wrap": True}


def _bubble(p: Product) -> dict[str, Any]:
    if p.sale_online is False:
        action = _note(BRANCH_ONLY)
    elif p.product_url:
        action = {"type": "button", "style": "primary", "height": "sm", "color": BRAND["primary"],
                  "action": {"type": "uri", "label": "สั่งซื้อ", "uri": p.product_url}}
    else:
        action = _note(NO_LINK)
    footer = [action]
    if p.sku:
        footer.append({"type": "text", "text": f"รหัสสินค้า {p.sku}", "size": "xxs", "color": BRAND["muted"],
                       "align": "center"})
    bubble: dict[str, Any] = {
        "type": "bubble",
        "size": "mega",
        "header": {
            "type": "box", "layout": "horizontal", "backgroundColor": BRAND["primary"],
            "paddingAll": "md", "paddingStart": "lg", "paddingEnd": "lg",
            "contents": [
                {"type": "text", "text": BRAND_NAME, "color": BRAND["header_text"], "size": "sm", "weight": "bold",
                 "flex": 0, "gravity": "center"},
                {"type": "text", "text": _cut(p.category or TAGLINE, CATEGORY_MAX), "color": BRAND["header_sub"],
                 "size": "xs", "align": "end", "gravity": "center"},
            ],
        },
        "body": {
            "type": "box", "layout": "vertical", "spacing": "md", "paddingAll": "lg",
            "backgroundColor": BRAND["card"],
            "contents": [
                {"type": "text", "text": _cut(p.name, NAME_MAX), "color": BRAND["title"], "weight": "bold",
                 "size": "lg", "wrap": True},
                _price_row(p),
                {"type": "separator", "color": BRAND["hairline"]},
                {"type": "text", "text": _cut(p.description or p.name, DESCRIPTION_MAX), "size": "sm",
                 "color": BRAND["body"], "wrap": True, "flex": 1},
            ],
        },
        "footer": {
            "type": "box", "layout": "vertical", "spacing": "sm", "paddingAll": "lg", "paddingTop": "none",
            "backgroundColor": BRAND["card"], "contents": footer,
        },
        "styles": {
            "header": {"backgroundColor": BRAND["primary"]},
            "body": {"backgroundColor": BRAND["card"]},
            "footer": {"backgroundColor": BRAND["card"], "separator": False},
        },
    }
    if p.image_url:
        bubble["hero"] = {"type": "image", "url": p.image_url, "size": "full", "aspectRatio": "20:13",
                          "aspectMode": "cover", "backgroundColor": BRAND["card"]}
    return bubble


def _compare_label(text: str) -> dict[str, Any]:
    return {"type": "text", "text": _cut(text, COMPARE_CELL_MAX), "size": "xs", "wrap": True,
            "flex": COMPARE_LABEL_FLEX, "color": BRAND["body"], "weight": "bold", "gravity": "center"}


def _compare_cell(text: str, **style: Any) -> dict[str, Any]:
    cell = {"type": "text", "text": _cut(text, COMPARE_CELL_MAX), "size": "xs", "wrap": True,
            "flex": COMPARE_CELL_FLEX, "align": "center", "color": BRAND["title"], "gravity": "center"}
    cell.update(style)
    return cell


def _compare_price(p: Product) -> dict[str, Any]:
    if p.price is None:
        return _compare_cell(NO_VALUE)
    items: list[dict[str, Any]] = [{"type": "text", "text": _baht(p.price), "size": "sm", "weight": "bold",
                                    "color": BRAND["accent"], "align": "center"}]
    if p.normal_price is not None:
        items.append({"type": "text", "text": _baht(p.normal_price), "size": "xxs", "align": "center",
                      "color": NORMAL_PRICE_COLOR, "decoration": "line-through"})
    return {"type": "box", "layout": "vertical", "flex": COMPARE_CELL_FLEX, "justifyContent": "center",
            "contents": items}


def _compare_row(contents: list[dict[str, Any]], stripe: bool) -> dict[str, Any]:
    row: dict[str, Any] = {"type": "box", "layout": "horizontal", "spacing": "sm", "paddingAll": "sm",
                           "contents": contents}
    if stripe:
        row["backgroundColor"] = COMPARE_STRIPE
    return row


def compare_bubble(table: CompareTable, products: list[Product]) -> dict[str, Any]:
    """The comparison card: brand per column (the AI's column title when brands repeat), the price
    from the products' price lines, then the AI's spec rows. Columns are matched to products by
    order only when the counts agree; otherwise there is no price row and the AI's titles are used."""
    n = min(len(table.headers), COMPARE_COLUMNS_MAX)
    matched = products[:n] if len(products) == len(table.headers) else []
    brands = [p.brand.strip() for p in matched]
    if matched and all(brands) and len({b.upper() for b in brands}) == n:
        titles = brands
    else:
        titles = table.headers[:n]
    rows = [_compare_row([{"type": "filler", "flex": COMPARE_LABEL_FLEX}]
                         + [_compare_cell(t, weight="bold", size="sm", color=BRAND["primary"]) for t in titles],
                         False),
            {"type": "separator", "color": BRAND["hairline"], "margin": "sm"}]
    if matched:
        rows.append(_compare_row([_compare_label("ราคา")] + [_compare_price(p) for p in matched], True))
    for i, (label, values) in enumerate(table.rows[:COMPARE_ROWS_MAX]):
        stripe = (i % 2 == 1) if matched else (i % 2 == 0)
        rows.append(_compare_row([_compare_label(label)] + [_compare_cell(v) for v in values[:n]], stripe))
    footer: list[dict[str, Any]] = [{"type": "text", "text": COMPARE_NOTE, "size": "xxs", "color": BRAND["muted"],
                                     "align": "center", "wrap": True}]
    if products:
        footer.append({"type": "text", "text": COMPARE_SWIPE, "size": "xxs", "color": BRAND["muted"],
                       "align": "center"})
    return {
        "type": "bubble",
        "size": "mega",
        "header": {
            "type": "box", "layout": "horizontal", "backgroundColor": BRAND["primary"],
            "paddingAll": "md", "paddingStart": "lg", "paddingEnd": "lg",
            "contents": [
                {"type": "text", "text": BRAND_NAME, "color": BRAND["header_text"], "size": "sm", "weight": "bold",
                 "flex": 0, "gravity": "center"},
                {"type": "text", "text": COMPARE_TITLE, "color": BRAND["header_sub"], "size": "xs", "align": "end",
                 "gravity": "center"},
            ],
        },
        "body": {"type": "box", "layout": "vertical", "paddingAll": "md", "spacing": "none",
                 "backgroundColor": BRAND["card"], "contents": rows},
        "footer": {"type": "box", "layout": "vertical", "spacing": "xs", "paddingAll": "md", "paddingTop": "none",
                   "backgroundColor": BRAND["card"], "contents": footer},
        "styles": {
            "header": {"backgroundColor": BRAND["primary"]},
            "body": {"backgroundColor": BRAND["card"]},
            "footer": {"backgroundColor": BRAND["card"], "separator": False},
        },
    }


def carousel(products: list[Product], table: CompareTable | None = None) -> dict[str, Any]:
    """Flex carousel of the first CAROUSEL_MAX products, cut further if it would pass 50 KB.
    With a comparison table its card comes first and counts toward CAROUSEL_MAX."""
    if table is None:
        bubbles = [_bubble(p) for p in products[:CAROUSEL_MAX]]
        alt = f"{BRAND_NAME} — รายการสินค้า"
    else:
        bubbles = [compare_bubble(table, products)] + [_bubble(p) for p in products[:CAROUSEL_MAX - 1]]
        alt = f"{BRAND_NAME} — {COMPARE_TITLE}"
    message = {"type": "flex", "altText": alt, "contents": {"type": "carousel", "contents": bubbles}}
    while len(bubbles) > 1 and len(json.dumps(message, ensure_ascii=False).encode()) > FLEX_MAX_BYTES:
        bubbles.pop()
    return message


def _compare_name(p: Product) -> str:
    return f"{p.name} (รหัส {p.sku})" if p.sku else p.name


def _compare_text(group: list[Product]) -> str:
    """What the button sends: full names + SKU (a product search finds a product by SKU far more
    reliably than by its name alone). Brand + last word of the name when too long."""
    text = "เปรียบเทียบ " + ", ".join(_compare_name(p) for p in group) + " ให้หน่อย"
    if len(text) > COMPARE_ASK_TEXT_MAX:
        short = [f"{p.brand} {p.name.split()[-1]}".strip() + (f" (รหัส {p.sku})" if p.sku else "") for p in group]
        text = "เปรียบเทียบ " + ", ".join(short) + " ให้หน่อย"
    return _cut(text, COMPARE_ASK_TEXT_MAX)


def compare_buttons(products: list[Product]) -> list[tuple[str, str]]:
    """(label, text) per group of 3 products in carousel order (CQ-01..06); a last group of one
    product is left out. None for fewer than 2 products."""
    groups = [products[i:i + COMPARE_COLUMNS_MAX] for i in range(0, len(products), COMPARE_COLUMNS_MAX)]
    buttons = []
    for i, group in enumerate(groups):
        if len(group) < 2:
            continue
        if i == 0:
            label = "📊 เทียบ 2 รุ่นนี้" if len(group) == 2 else "📊 เทียบ 3 รุ่นแรก"
        else:
            first = i * COMPARE_COLUMNS_MAX + 1
            label = f"📊 เทียบรุ่น {first}-{first + len(group) - 1}"
        buttons.append((label, _compare_text(group)))
    return buttons


def quick_reply(questions: list[str], buttons: list[tuple[str, str]] | None = None) -> dict[str, Any] | None:
    """Compare buttons first (label, text), then the suggested questions (the whole question is
    sent as typed); 13 at most."""
    pairs = list(buttons or []) + [(_cut(q, QUICK_LABEL_MAX), q) for q in questions]
    items = [
        {"type": "action", "action": {"type": "message", "label": _cut(label, QUICK_LABEL_MAX), "text": text}}
        for label, text in pairs[:QUICK_REPLY_MAX]
    ]
    return {"items": items} if items else None
