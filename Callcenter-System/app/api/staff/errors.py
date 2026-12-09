"""Error bodies of the Staff API: `{"error": "<code>", "message": "<Thai text>"}` (API_CONTRACT.md).

Handlers are app-wide, but only paths under /api get the contract body for plain HTTP errors;
the LINE webhook keeps FastAPI's default answers.
"""

from __future__ import annotations

import logging

from psycopg_pool import PoolTimeout
from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.handoff import TicketConflict
from app.repositories.tickets import NotReady
from app.services.staff_tickets import AlreadyClaimed, TicketNotFound

log = logging.getLogger("line_chat.staff_api")

MESSAGES = {
    "bad_request": "ข้อมูลไม่ครบหรือไม่ถูกต้อง",
    "unauthenticated": "กรุณาเข้าสู่ระบบ",
    "invalid_credentials": "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง",
    "not_allowed": "บัญชียังไม่ได้รับสิทธิ์ใช้งาน ติดต่อผู้ดูแลระบบ",
    "forbidden": "ไม่มีสิทธิ์ทำรายการนี้",
    "csrf": "คำขอไม่ถูกต้อง กรุณาโหลดหน้าใหม่",
    "not_found": "ไม่พบข้อมูล",
    "already_claimed": "มีคนรับเคสนี้แล้ว",
    "conflict": "สถานะของเคสเปลี่ยนไปแล้ว ทำรายการนี้ไม่ได้",
    "throttled": "ใส่รหัสผิดหลายครั้ง กรุณารอสักครู่แล้วลองใหม่",
    "ad_unavailable": "ติดต่อระบบบัญชีบริษัทไม่ได้ ลองใหม่ภายหลัง",
    "busy": "ระบบกำลังทำงานหนัก ลองใหม่อีกครั้ง",
    "not_ready": "ส่วนตั๋วและข้อมูลลูกค้ายังไม่เปิดใช้งาน",
    "gone": "LINE ลบไฟล์นี้แล้ว ดูไม่ได้อีก",
    "processing": "LINE กำลังเตรียมไฟล์ ลองใหม่อีกครู่",
    "line_unavailable": "ติดต่อ LINE ไม่ได้ ลองใหม่ภายหลัง",
    "too_large": "ไฟล์ใหญ่เกินที่ระบบเปิดได้",
}

_BY_STATUS = {400: "bad_request", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 409: "conflict"}


class ApiError(Exception):
    def __init__(
        self, status: int, code: str, message: str | None = None, headers: dict[str, str] | None = None
    ) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.message = message if message is not None else MESSAGES.get(code)
        self.headers = headers


def error_response(status: int, code: str, message: str | None = None, headers: dict[str, str] | None = None) -> JSONResponse:
    body = {"error": code, "message": message if message is not None else MESSAGES.get(code)}
    return JSONResponse(body, status_code=status, headers=headers)


async def _api_error(request: Request, exc: Exception) -> Response:
    assert isinstance(exc, ApiError)
    return error_response(exc.status, exc.code, exc.message, exc.headers)


async def _validation(request: Request, exc: Exception) -> Response:
    assert isinstance(exc, RequestValidationError)
    # Field names only: the error's `input` could hold a password or message text.
    fields = sorted({str(e.get("loc", ("?",))[-1]) for e in exc.errors()})
    return error_response(400, "bad_request", f"{MESSAGES['bad_request']}: {', '.join(fields)}")


async def _http(request: Request, exc: Exception) -> Response:
    assert isinstance(exc, StarletteHTTPException)
    if not request.url.path.startswith("/api/"):
        return await http_exception_handler(request, exc)
    code = _BY_STATUS.get(exc.status_code, "bad_request" if exc.status_code < 500 else "server_error")
    return error_response(exc.status_code, code, headers=getattr(exc, "headers", None))


async def _busy(request: Request, exc: Exception) -> Response:
    """Every pooled connection was in use for DB_POOL_TIMEOUT_S (app/db.py): 503, try again."""
    return error_response(503, "busy", headers={"Retry-After": "2"})


async def _not_ready(request: Request, exc: Exception) -> Response:
    return error_response(503, "not_ready")


async def _not_found(request: Request, exc: Exception) -> Response:
    return error_response(404, "not_found")


async def _conflict(request: Request, exc: Exception) -> Response:
    if isinstance(exc, AlreadyClaimed):
        return error_response(409, "already_claimed")
    return error_response(409, "conflict")


def install(app: FastAPI) -> None:
    app.add_exception_handler(ApiError, _api_error)
    app.add_exception_handler(RequestValidationError, _validation)
    app.add_exception_handler(StarletteHTTPException, _http)
    app.add_exception_handler(NotReady, _not_ready)
    app.add_exception_handler(PoolTimeout, _busy)
    app.add_exception_handler(TicketNotFound, _not_found)
    app.add_exception_handler(TicketConflict, _conflict)
