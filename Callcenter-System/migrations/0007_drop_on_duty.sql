-- 0007: drop staff_sessions.on_duty (DESIGN §4 "0001")
-- The "เข้ากะ" (shift) switch was dropped by the owner on 2026-11-05: logged in with the web open
-- = online (app/repositories/staff_sessions.py). No code reads or writes the column; the owner
-- asked for it to be removed on 2026-11-09.

ALTER TABLE staff_sessions DROP COLUMN on_duty;
