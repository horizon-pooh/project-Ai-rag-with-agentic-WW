"""/api/admin/dashboard/service: the Admin service dashboard (admin only; DESIGN §8
"สูตร Dashboard งานบริการ", API_CONTRACT "Dashboard"). Read only; numbers come from
app/services/dashboard.py. No customer data and no per-staff numbers in the answer.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query

from app.api.staff.deps import AdminSession, csrf_guard
from app.api.staff.errors import ApiError
from app.db import connect
from app.services import dashboard
from app.services.dashboard import Period

router = APIRouter(dependencies=[Depends(csrf_guard)])


@router.get("/api/admin/dashboard/service")
def service_dashboard(
    session: AdminSession,
    period: Period = "today",
    store_id: Annotated[str | None, Query(max_length=16)] = None,  # store.store, e.g. S017
) -> dict[str, Any]:
    with connect() as conn:
        body = dashboard.service_dashboard(conn, store_id=store_id, period=period)
    if body is None:
        raise ApiError(404, "not_found")
    return body
