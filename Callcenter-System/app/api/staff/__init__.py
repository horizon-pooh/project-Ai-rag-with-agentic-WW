"""Staff API (DESIGN §8, docs/API_CONTRACT.md): AD login + session, tickets, live events, admin.

Rules it keeps (STRUCTURE_UX §7): no SQL here (app/repositories/), no conversation state
changes except through app/core/handoff.py, nothing sent to LINE except through sendGuard (customer
media is only read, through app/services/media.py), no AI call.
"""

from __future__ import annotations

from fastapi import APIRouter

from app.api.staff import admin, auth, dashboard, events, media, roles, tickets

routers: tuple[APIRouter, ...] = (
    auth.router, tickets.router, media.router, events.router, admin.router, roles.router, dashboard.router
)
