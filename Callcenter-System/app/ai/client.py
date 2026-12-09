"""AI client: any OpenAI-compatible chat completions endpoint (DESIGN §1 "AI", §9).

    POST {AI_BASE_URL}/chat/completions  {"model": AI_MODEL, "messages": [...]}

Plug in your own AI here (a RAG / agentic service, a local model server, a hosted API): it only
has to speak the OpenAI chat completions format. We send no `tools`; the answer is markdown and
product lists in it become LINE cards (app/ai/answer_format.py). A RAG answer that searches
products can take minutes, chit-chat a few seconds: set AI_TIMEOUT_S to match your service.

Env (read by load_ai_client):
    AI_BASE_URL         e.g. http://127.0.0.1:8080/v1   (unset = no AI, the worker echoes)
    AI_MODEL            the model name your service expects
    AI_API_KEY          optional, sent as "Authorization: Bearer ..."
    AI_TIMEOUT_S=180    one request, connect + answer
    AI_CONCURRENCY=4    requests at once for the whole system: every worker thread on every ② machine
                        (DESIGN §9; shared slots in PostgreSQL, app/ai/slots.py, AIC 2026-11-27)
    AI_QUEUE_WAIT_S=60  longest wait for a free slot before giving up (apology to the customer)
    AI_MAX_TOKENS, AI_TEMPERATURE   sent only when set

Only `messages.text_redacted` is ever sent (built in app/ai/prompt.py). Logs carry status codes,
token counts and timings only, never the text (the `httpx` logger stays at WARNING in the worker).
"""

from __future__ import annotations

import logging
import os
import re
import time
from dataclasses import dataclass, field
from typing import Any

import httpx

from app.ai.slots import SharedSlots, SlotsUnavailable

log = logging.getLogger("line_chat.ai")

# Some models put their reasoning in the answer; it must never reach a customer.
_THINK = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)


class AiError(Exception):
    """No usable answer: gateway down, timeout, bad status, empty reply, all slots busy."""


@dataclass(frozen=True)
class AiConfig:
    base_url: str
    model: str
    api_key: str | None = field(default=None, repr=False)
    timeout_s: float = 180.0
    concurrency: int = 4
    queue_wait_s: float = 60.0
    max_tokens: int | None = None
    temperature: float | None = None


def _env_number(name: str, default: float | None, cast: type) -> Any:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = cast(raw)
    except ValueError:
        raise SystemExit(f"{name} must be a number") from None
    if value <= 0 and name != "AI_TEMPERATURE":
        raise SystemExit(f"{name} must be above 0")
    return value


def load_ai_config() -> AiConfig | None:
    """None when AI_BASE_URL is not set (development without the gateway: echo answers)."""
    base_url = os.environ.get("AI_BASE_URL", "").strip().rstrip("/")
    if not base_url:
        return None
    model = os.environ.get("AI_MODEL", "").strip()
    if not model:
        raise SystemExit("AI_MODEL is required when AI_BASE_URL is set")
    return AiConfig(
        base_url=base_url,
        model=model,
        api_key=os.environ.get("AI_API_KEY", "").strip() or None,
        timeout_s=_env_number("AI_TIMEOUT_S", 180.0, float),
        concurrency=_env_number("AI_CONCURRENCY", 4, int),
        queue_wait_s=_env_number("AI_QUEUE_WAIT_S", 60.0, float),
        max_tokens=_env_number("AI_MAX_TOKENS", None, int),
        temperature=_env_number("AI_TEMPERATURE", None, float),
    )


class AiClient:
    """Thread-safe; one per process. `slots` is the limit of DESIGN §9 for the whole system
    (until 2026-11-27 a semaphore per process: 2 machines asked 8 at once, C-07)."""

    def __init__(self, config: AiConfig, slots: SharedSlots | None = None) -> None:
        self.config = config
        headers = {"Content-Type": "application/json"}
        if config.api_key:
            headers["Authorization"] = f"Bearer {config.api_key}"
        self._http = httpx.Client(
            base_url=config.base_url + "/",
            headers=headers,
            timeout=httpx.Timeout(config.timeout_s, connect=min(5.0, config.timeout_s)),
        )
        self._slots = slots or SharedSlots(config.concurrency)

    def close(self) -> None:
        self._http.close()
        self._slots.close()

    def chat(self, messages: list[dict[str, str]]) -> str:
        """The assistant's answer text. Raises AiError (never returns an empty string)."""
        try:
            slot = self._slots.acquire(timeout=self.config.queue_wait_s)
        except SlotsUnavailable as exc:  # no database = no limit: do not ask (AIC-07)
            log.error("ai slot database unreachable (%s): not asking the AI", exc)
            raise AiError("busy: slot database unreachable") from None
        if slot is None:
            raise AiError("busy: no free slot")
        body: dict[str, Any] = {"model": self.config.model, "messages": messages}
        if self.config.max_tokens is not None:
            body["max_tokens"] = self.config.max_tokens
        if self.config.temperature is not None:
            body["temperature"] = self.config.temperature
        started = time.monotonic()
        try:
            try:
                response = self._http.post("chat/completions", json=body)
            except httpx.TimeoutException:
                raise AiError("timeout") from None
            except httpx.HTTPError as exc:
                raise AiError(f"network: {exc.__class__.__name__}") from None
        finally:
            self._slots.release(slot)
        elapsed_ms = int((time.monotonic() - started) * 1000)
        if response.status_code != 200:
            log.warning("ai http=%s ms=%d", response.status_code, elapsed_ms)
            raise AiError(f"http {response.status_code}")
        try:
            data = response.json()
            choice = data["choices"][0]
            content = choice["message"].get("content") or ""
        except (ValueError, KeyError, IndexError, TypeError, AttributeError):
            raise AiError("bad response shape") from None
        answer = _THINK.sub("", str(content)).strip()
        usage = data.get("usage") if isinstance(data, dict) else None
        log.info(
            "ai ok ms=%d finish=%s tokens_in=%s tokens_out=%s",
            elapsed_ms,
            choice.get("finish_reason"),
            usage.get("prompt_tokens") if isinstance(usage, dict) else "?",
            usage.get("completion_tokens") if isinstance(usage, dict) else "?",
        )
        if not answer:
            raise AiError("empty answer")
        return answer


def load_ai_client() -> AiClient | None:
    config = load_ai_config()
    return AiClient(config) if config else None
