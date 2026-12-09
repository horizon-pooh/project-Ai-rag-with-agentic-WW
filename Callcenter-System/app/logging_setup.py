"""Logging for app.main and app.worker: the console as before, plus a daily file under data/logs/.

    data/logs/app.log      web app (webhook, Staff API, SSE, uvicorn)
    data/logs/worker.log   worker (AI, LINE sends, images, profiles, sweepers)

A new file starts at midnight; the old one is kept as app.log.2026-11-12 and deleted after
LOG_KEEP_DAYS (default 30). Each process writes its own file: two processes renaming the same
file at midnight would fail on Windows.

What goes in is the same as the console: ids, counts and states only, never customer text,
names, phones or LINE user ids (STRUCTURE_UX §9.1 #9). httpx request lines are silenced because
some LINE URLs carry a user id. Keep the folder out of shared drives and backups anyway.

Env (optional): LOG_DIR (default data/logs, relative = from the project root; "off" = console
only), LOG_KEEP_DAYS (1-365, default 30).
"""

from __future__ import annotations

import logging
import os
from logging.handlers import TimedRotatingFileHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DIR = "data/logs"
DEFAULT_KEEP_DAYS = 30


def _keep_days() -> int:
    try:
        days = int(os.environ.get("LOG_KEEP_DAYS") or DEFAULT_KEEP_DAYS)
    except ValueError:
        return DEFAULT_KEEP_DAYS
    return min(max(days, 1), 365)


def setup_logging(name: str, fmt: str) -> Path | None:
    """Console + data/logs/<name>.log. Returns the file path, or None when LOG_DIR=off."""
    logging.basicConfig(level=logging.INFO, format=fmt)
    logging.getLogger("httpx").setLevel(logging.WARNING)  # request lines carry URLs (profile: LINE user id)

    raw = os.environ.get("LOG_DIR", "").strip() or DEFAULT_DIR
    if raw.lower() in ("off", "none", "false", "0"):
        return None
    folder = Path(raw)
    if not folder.is_absolute():
        folder = ROOT / folder
    try:
        folder.mkdir(parents=True, exist_ok=True)
        handler = TimedRotatingFileHandler(
            folder / f"{name}.log", when="midnight", backupCount=_keep_days(), encoding="utf-8", delay=True
        )
    except OSError as exc:  # a log folder problem must not stop the app
        logging.getLogger("line_chat").warning("log file disabled: %s", exc.__class__.__name__)
        return None
    handler.setFormatter(logging.Formatter(fmt))
    logging.getLogger().addHandler(handler)
    return Path(handler.baseFilename)
