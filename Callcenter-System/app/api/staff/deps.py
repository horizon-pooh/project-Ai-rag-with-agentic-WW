"""Session cookie, CSRF guard and role checks for the Staff API (DESIGN §8, API_CONTRACT "Common rules").

The cookie `lc_session` holds a random token; the database holds only its sha256, so a leaked
database or backup cannot be replayed as a login. SameSite=Strict plus the custom header on
every state change (a cross-site form cannot set it) is the CSRF defence.
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime
from typing import Annotated

from fastapi import Depends, Request, Response

from app.api.staff.errors import ApiError
from app.db import connect
from app.repositories import staff_sessions
from app.repositories.staff_sessions import SessionInfo

COOKIE = "lc_session"
CSRF_HEADER = "X-Requested-With"
CSRF_VALUE = "line-chat-web"
_STATE_CHANGING = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def new_token() -> tuple[str, bytes]:
    """(cookie token, sha256 stored in staff_sessions.token_hash)."""
    token = secrets.token_urlsafe(32)
    return token, hash_token(token)


def hash_token(token: str) -> bytes:
    return hashlib.sha256(token.encode("ascii", errors="replace")).digest()


def _secure(request: Request) -> bool:
    # uvicorn trusts X-Forwarded-Proto from 127.0.0.1 only, so a local HTTPS proxy counts.
    return request.url.scheme == "https"


def set_session_cookie(response: Response, request: Request, token: str, expires_at: datetime) -> None:
    max_age = max(0, int((expires_at - datetime.now(expires_at.tzinfo)).total_seconds()))
    response.set_cookie(
        COOKIE, token, max_age=max_age, path="/", httponly=True, samesite="strict", secure=_secure(request)
    )


def clear_session_cookie(response: Response, request: Request) -> None:
    response.delete_cookie(COOKIE, path="/", httponly=True, samesite="strict", secure=_secure(request))


def csrf_guard(request: Request) -> None:
    if request.method in _STATE_CHANGING and request.headers.get(CSRF_HEADER) != CSRF_VALUE:
        raise ApiError(403, "csrf")


def cookie_token_hash(request: Request) -> bytes | None:
    token = request.cookies.get(COOKIE)
    return hash_token(token) if token else None


def current_staff(request: Request) -> SessionInfo:
    """The live session of the caller, or 401 `unauthenticated` (missing, expired, revoked, blocked)."""
    token_hash = cookie_token_hash(request)
    if token_hash is None:
        raise ApiError(401, "unauthenticated")
    with connect() as conn:
        session = staff_sessions.find_live(conn, token_hash)
    if session is None:
        raise ApiError(401, "unauthenticated")
    return session


def require_admin(session: Annotated[SessionInfo, Depends(current_staff)]) -> SessionInfo:
    if session.staff.role != "admin":
        raise ApiError(403, "forbidden")
    return session


# Roles that work with customers: tickets, chat, images, SSE (DESIGN §8 "สิทธิ์ตาม role").
# dev sees system dashboards only, never customer data.
SUPPORT_ROLES = frozenset({"admin", "user"})  # 'user' was 'staff' before migration 0014


def require_support(session: Annotated[SessionInfo, Depends(current_staff)]) -> SessionInfo:
    if session.staff.role not in SUPPORT_ROLES:
        raise ApiError(403, "forbidden")
    return session


StaffSession = Annotated[SessionInfo, Depends(current_staff)]  # any role: /api/me, heartbeat
SupportSession = Annotated[SessionInfo, Depends(require_support)]  # admin | user
AdminSession = Annotated[SessionInfo, Depends(require_admin)]


def store_scope(session: SessionInfo) -> str | None:
    """Store whose tickets this person may see: None = all (admin). Pilot: one store per office."""
    if session.staff.role == "admin":
        return None
    if session.staff.role != "user":
        raise ApiError(403, "forbidden")
    if session.store_id is None:
        raise ApiError(403, "forbidden", "สาขาของบัญชีนี้ยังไม่เปิดใช้งานในระบบ")
    return session.store_id
