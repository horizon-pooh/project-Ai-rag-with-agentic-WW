-- 0005: close-case options managed by admins + the close note (API_CONTRACT "Tickets", "Admin")
-- Until now the options were a list in app/services/staff_tickets.py (DISPOSITIONS). They move
-- here so admins can add / rename / hide / reorder / delete them in the web (/admin/dispositions).
-- `key` never changes once made: tickets.close_disposition stores it, so an old ticket keeps its
-- label after a rename. A used option cannot be deleted (FK RESTRICT): admins hide it instead.
-- tickets.close_note = what staff typed when closing (required for options with needs_note,
-- e.g. "อื่นๆ"). It may hold customer details: never logged, never in ticket_events.meta; it is
-- removed with its ticket (line_users CASCADE), like the ticket's other data.

-- Keys made by the app for new options: 'c' || nextval(...) -> c1, c2, ...
CREATE SEQUENCE close_dispositions_key_seq;

CREATE TABLE close_dispositions (
    key        text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
    label      text NOT NULL CHECK (
                   label = btrim(label)
                   AND char_length(btrim(label)) BETWEEN 1 AND 100
                   AND label !~ '[[:cntrl:]]'),
    needs_note boolean NOT NULL DEFAULT false,   -- the close dialog asks for a note and requires it
    active     boolean NOT NULL DEFAULT true,    -- false = hidden from the close dialog, label still shown
    sort_order integer NOT NULL,                 -- dialog order (ties: key)
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
-- one label per meaning: "อื่นๆ" and " อื่นๆ " / "OTHER" and "other" are the same option
CREATE UNIQUE INDEX close_dispositions_label_idx ON close_dispositions (lower(btrim(label)));

-- the four options that were hard-coded, same keys, labels and order
INSERT INTO close_dispositions (key, label, needs_note, sort_order) VALUES
    ('resolved',    'ตอบคำถาม/แก้ปัญหาแล้ว', false, 1),
    ('forwarded',   'ส่งต่อสาขา/แผนกอื่น',    false, 2),
    ('no_response', 'ลูกค้าไม่ตอบกลับ',        false, 3),
    ('other',       'อื่นๆ',                  true,  4);

-- set only by a staff close (the app trims it; blank = NULL)
ALTER TABLE tickets
    ADD COLUMN close_note text,
    ADD CONSTRAINT tickets_close_note_check
        CHECK (close_note IS NULL OR (char_length(close_note) BETWEEN 1 AND 500 AND close_reason = 'staff_closed'));

-- every stored key must be an option (existing rows hold only 'resolved' when this was written)
ALTER TABLE tickets
    ADD CONSTRAINT tickets_close_disposition_fkey
        FOREIGN KEY (close_disposition) REFERENCES close_dispositions (key) ON DELETE RESTRICT;
-- used_count on the Admin page, and the FK check when an option is deleted
CREATE INDEX tickets_close_disposition_idx ON tickets (close_disposition) WHERE close_disposition IS NOT NULL;
