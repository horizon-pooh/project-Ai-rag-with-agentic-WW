"""Manual check of the AI gateway with the worker's own client and system prompt.

Reads AI_* from .env at the project root. Sends one made-up question (no customer data).
Run from the project root:
    python scripts/ai_probe.py
    python scripts/ai_probe.py "สว่านไร้สายแบบไหนเหมาะกับงานบ้าน"
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

from app.ai.answer_format import parse_products, split_suggestions  # noqa: E402
from app.ai.client import AiError, load_ai_client  # noqa: E402
from app.ai.prompt import build_messages  # noqa: E402


def main() -> int:
    load_dotenv(ROOT / ".env")
    client = load_ai_client()
    if client is None:
        print("AI_BASE_URL is not set in .env")
        return 1
    question = sys.argv[1] if len(sys.argv) > 1 else "พัดลมตั้งพื้น 16 นิ้ว"
    print("product search can take 1-4 minutes...")
    cfg = client.config
    print(f"url={cfg.base_url}/chat/completions model={cfg.model} key={'set' if cfg.api_key else 'none'}")
    history = [{"sender_type": "customer", "message_type": "text", "text_redacted": question}]
    started = time.monotonic()
    try:
        answer = client.chat(build_messages(history))
    except AiError as exc:
        print(f"FAILED after {time.monotonic() - started:.1f}s: {exc}")
        return 1
    finally:
        client.close()
    print(f"OK in {time.monotonic() - started:.1f}s\n---\n{answer}\n---")
    content, suggestions = split_suggestions(answer)
    products = parse_products(content)
    print(f"cards={len(products)} quick_replies={len(suggestions)}")
    for p in products[:10]:
        price = f"{p.price:,.2f}" if p.price is not None else "-"
        print(f"  {p.sku or '?'} | {p.name[:60]} | {price} | img={'y' if p.image_url else 'n'} | {p.product_url or '-'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
