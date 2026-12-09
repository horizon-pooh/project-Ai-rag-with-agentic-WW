"""/api/auth/* and /api/me*: AD login, session, heartbeat (API_CONTRACT "Auth and session").

Login reuses app/auth/ldap.py exactly as scripts/whoami_web.py does (resolve_domain → throttle
→ authenticate), then syncs staff_users by objectGUID, which also works out the role from our
database (migration 0011, app/repositories/staff.py), and issues a session of one shift. No role
= 403 `not_allowed`, no session. The password is passed to AD and dropped: it is never
stored, logged or echoed in an error (STRUCTURE_UX §4, §7 #10).
"""

from __future__ import annotations

import logging
import re
from typing import Any

import psycopg
from fastapi import APIRouter, Depends, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.api.staff.config import StaffApiConfig
from app.api.staff.deps import (
    StaffSession,
    clear_session_cookie,
    cookie_token_hash,
    csrf_guard,
    new_token,
    set_session_cookie,
)
from app.api.staff.errors import ApiError
from app.auth.ldap import (
    AccountLocked,
    AdUser,
    InvalidCredentials,
    LdapConfig,
    LdapUnavailable,
    PasswordChangeRequired,
    authenticate,
    resolve_domain,
)
from app.auth.throttle import DbLoginThrottle, user_key
from app.db import PoolTimeout, connect
from app.repositories import staff as staff_repo
from app.repositories import staff_sessions
from app.repositories.ops_flags import kill_switch_on
from app.repositories.staff_sessions import SessionInfo

log = logging.getLogger("line_chat.staff_auth")

# Characters AD never allows in sAMAccountName ("/ \ [ ] : ; | = , + * ? < > @" and the double quote),
# plus control characters. A name with one is refused before AD and before the counter: a
# spelling AD might map to the same account (e.g. name@domain) must not get its own count (C-05n).
_NOT_IN_SAM = re.compile(r'["/\\[\]:;|=,+*?<>@\x00-\x1f\x7f]')
SAM_MAX = 64  # AD keeps sAMAccountName to 20; generous on purpose

NO_ROLE_TEXT = "บัญชียังไม่ได้รับสิทธิ์ใช้งาน ติดต่อผู้ดูแลระบบ"
BLOCKED_TEXT = "บัญชีนี้ถูกระงับการใช้งาน ติดต่อผู้ดูแลระบบ"

router = APIRouter(dependencies=[Depends(csrf_guard)])


class LoginBody(BaseModel):
    domain: str | None = Field(default=None, max_length=64)
    username: str = Field(min_length=1, max_length=256)
    password: str = Field(min_length=1, max_length=256, repr=False)


class HeartbeatBody(BaseModel):
    visible: bool = True  # sent by the web; ignored since presence no longer needs a visible page


def me_body(session: SessionInfo) -> dict[str, Any]:
    s = session.staff
    return {
        "id": s.id,
        "name": s.display_name,
        "role": s.role,
        "department": s.department,
        "office": s.office,
        "session_expires_at": session.expires_at,
        "sending_paused": _sending_paused(),
    }


def _sending_paused() -> bool:
    """ops_flags.kill_switch: nothing leaves for LINE, staff replies included (the web shows a banner)."""
    with connect() as conn:
        return kill_switch_on(conn)


# ---- login -----------------------------------------------------------------------------------

def _domain_key(config: LdapConfig, value: str | None) -> str | None:
    """The contract sends the NetBIOS name ("EXAMPLE"); ldap.py keys domains by env suffix ("EX")."""
    wanted = (value or "").strip().upper()
    for key, domain in config.domains.items():
        if wanted in (key, domain.netbios):
            return key
    return value


def _ad_login(config: LdapConfig, throttle: DbLoginThrottle, body: LoginBody) -> AdUser:
    domain_key = _domain_key(config, body.domain)
    try:
        ad_domain, ad_name = resolve_domain(config, domain_key, body.username)
    except InvalidCredentials:
        raise ApiError(401, "invalid_credentials") from None
    if not ad_name or len(ad_name) > SAM_MAX or _NOT_IN_SAM.search(ad_name):
        raise ApiError(401, "invalid_credentials")  # never sent to AD, so nothing to count
    key = user_key(ad_domain.netbios, ad_name)
    try:
        attempt, wait = throttle.reserve(key)  # counted before AD is asked (C-05b)
    except (psycopg.Error, PoolTimeout) as exc:
        log.error("login counter unavailable (%s): login refused, AD not asked", exc.__class__.__name__)
        raise ApiError(503, "busy", headers={"Retry-After": "2"}) from None
    if attempt is None:
        raise ApiError(
            429,
            "throttled",
            f"ใส่รหัสผิดหลายครั้ง รอประมาณ {wait // 60 + 1} นาทีแล้วลองใหม่ (กันบัญชี AD ถูกล็อก)",
            headers={"Retry-After": str(wait)},
        )

    try:
        user = authenticate(config, domain_key, body.username, body.password)
    except PasswordChangeRequired:
        _cancel(throttle, attempt)
        raise ApiError(
            401,
            "invalid_credentials",
            "ต้องตั้งรหัสผ่านใหม่ก่อน: กด Ctrl+Alt+Del บนเครื่อง Windows แล้วเลือก Change a password จากนั้นลองใหม่",
        ) from None
    except AccountLocked:
        _cancel(throttle, attempt)
        raise ApiError(
            401, "invalid_credentials", "บัญชีถูกล็อกจากการใส่รหัสผิดหลายครั้ง ติดต่อ IT หรือรอให้ปลดล็อกอัตโนมัติ"
        ) from None
    except InvalidCredentials:  # the reserved row stays: it is this failure
        log.info("login failed: invalid credentials")
        raise ApiError(401, "invalid_credentials") from None
    except LdapUnavailable as exc:
        _cancel(throttle, attempt)
        log.warning("AD unavailable: %s", str(exc)[:200])
        raise ApiError(503, "ad_unavailable") from None
    try:
        throttle.reset(key)
    except (psycopg.Error, PoolTimeout) as exc:  # the login itself is fine; old tries age out
        log.warning("login counter not reset (%s)", exc.__class__.__name__)
    if not user.guid:
        log.warning("AD record without objectGUID; login refused")
        raise ApiError(503, "ad_unavailable")
    return user


def _cancel(throttle: DbLoginThrottle, attempt: int) -> None:
    """The try did not count (AD did not answer the password question)."""
    try:
        throttle.cancel(attempt)
    except (psycopg.Error, PoolTimeout) as exc:  # it stays counted until the window passes: the safe side
        log.warning("login counter: try not cancelled (%s)", exc.__class__.__name__)


def _open_session(user: AdUser, hours: int) -> tuple[str, SessionInfo] | str:
    """Sync staff_users (a role change is audited by the database trigger), then open a session.

    Returns the refusal text instead when the account is blocked or has no role; the AD sync
    still commits, so the Admin page lists the person under "รอกำหนดสิทธิ์".
    """
    with connect() as conn:
        staff = staff_repo.sync_from_ad(conn, user)
        if not staff.active:
            log.info("login refused: staff=%s is blocked", staff.id)
            return BLOCKED_TEXT
        if staff.role is None:
            log.info("login refused: staff=%s has no role", staff.id)
            return NO_ROLE_TEXT
        token, token_hash = new_token()
        staff_sessions.create_session(conn, token_hash, staff.id, hours)
        session = staff_sessions.find_live(conn, token_hash)
    if session is None:  # e.g. blocked or role removed between the two statements
        return NO_ROLE_TEXT
    log.info("login ok: staff=%s role=%s", staff.id, staff.role)
    return token, session


@router.get("/api/auth/domains")
def domains(request: Request) -> dict[str, Any]:
    config: LdapConfig = request.app.state.ldap_config
    labels = request.app.state.staff_config.domain_labels
    return {"domains": [{"key": d.netbios, "label": labels.get(k, d.netbios)} for k, d in config.domains.items()]}


@router.post("/api/auth/login")
def login(request: Request, body: LoginBody) -> JSONResponse:
    # Sync on purpose: FastAPI runs it in a worker thread; the AD call blocks 1–3 s.
    state = request.app.state
    staff_config: StaffApiConfig = state.staff_config
    user = _ad_login(state.ldap_config, state.login_throttle, body)
    opened = _open_session(user, staff_config.session_hours)
    if isinstance(opened, str):
        raise ApiError(403, "not_allowed", opened)
    token, session = opened
    response = JSONResponse(jsonable_encoder(me_body(session)))
    response.headers["Cache-Control"] = "no-store"
    set_session_cookie(response, request, token, session.expires_at)
    return response


@router.post("/api/auth/logout", status_code=204, response_class=Response)
def logout(request: Request) -> Response:
    token_hash = cookie_token_hash(request)
    if token_hash is not None:
        with connect() as conn:
            staff_sessions.revoke(conn, token_hash)
    response = Response(status_code=204)
    clear_session_cookie(response, request)
    return response


# ---- me --------------------------------------------------------------------------------------

@router.get("/api/me")
def me(session: StaffSession) -> dict[str, Any]:
    return me_body(session)


@router.post("/api/me/heartbeat", status_code=204, response_class=Response)
def heartbeat(session: StaffSession, body: HeartbeatBody) -> Response:
    # Logged in with the web open = online (owner's decision 2026-11-05: no shift switch), so a
    # hidden tab counts too; touch() writes at most once a minute.
    with connect() as conn:
        staff_sessions.touch(conn, session.token_hash)
    return Response(status_code=204)
