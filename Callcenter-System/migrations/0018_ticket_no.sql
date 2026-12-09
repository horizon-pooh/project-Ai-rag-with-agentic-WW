-- 0018: tickets.ticket_no, the readable ticket number staff see and search (owner 2026-11-12
-- "ใช้ AA00001 กับตั๋ว ตัด I กับ O ออก"; dropped 2026-11-16 with the sheet, asked again 2026-11-26).
--
--   2 letters from 24 (A-Z without I and O, which read like 1 and 0) + 5 digits 00001-99999
--   id 1 = AA00001 · 99,999 = AA99999 · 100,000 = AB00001 · 2,399,977 = BA00001
--   last = 24 * 24 * 99,999 = 57,599,424 = ZZ99999 (about 15 years at 10,000 tickets a day)
--
-- tickets.id (bigint) stays the key every table joins on. ticket_no is computed from id by the
-- database (generated column): never typed by code, never duplicated, sorted like id.
-- Past ZZ99999 the function returns NULL: the ticket still opens, it only has no ticket_no, and
-- the sweeper logs a WARNING long before that (app/services/ticket_sweeper.py TICKET_NO_WARN_AT).
-- Not personal data: it says nothing about the customer.

CREATE FUNCTION format_ticket_no(id bigint) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    RETURN CASE WHEN id BETWEEN 1 AND 57599424 THEN
        substr('ABCDEFGHJKLMNPQRSTUVWXYZ', (((id - 1) / 99999) / 24)::int + 1, 1)
        || substr('ABCDEFGHJKLMNPQRSTUVWXYZ', (((id - 1) / 99999) % 24)::int + 1, 1)
        || lpad((((id - 1) % 99999) + 1)::text, 5, '0')
    END;

COMMENT ON FUNCTION format_ticket_no(bigint) IS
    'tickets.id -> AA00001 (0018): 24 letters without I/O, 5 digits; NULL outside 1..57599424';

ALTER TABLE tickets ADD COLUMN ticket_no text GENERATED ALWAYS AS (format_ticket_no(id)) STORED;

CREATE UNIQUE INDEX tickets_ticket_no_key ON tickets (ticket_no);

COMMENT ON COLUMN tickets.ticket_no IS
    'readable ticket number AA00001 computed from id (0018); NULL only past ZZ99999';
