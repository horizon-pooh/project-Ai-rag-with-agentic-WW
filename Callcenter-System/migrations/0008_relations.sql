-- 0008: relations that were computed or matched by text become stored keys (DESIGN §4 "0008").
-- Nothing is removed here; 0009 moves the work-in-progress columns out and drops the old ones.
--
--   messages.ticket_id               the ticket a message belongs to (was: derived from timestamps)
--   messages.line_message_id         LINE's message id (was: read out of line_raw_events.payload)
--   tickets.read_upto_message_id     "staff have read up to here" (0009 drops messages.read_at)
--   staff_users.branch_id            the branch of the AD office (was: text match on every request)
--   conversation/ticket state        the invariant of app/core/handoff.py, now checked at commit
--   length limits                    messages.text / text_redacted / send_error, line_raw_events.error
--   data_subject_requests            what was erased for whom (STRUCTURE_UX §9.1 #10, §9.4)

-- ---- messages.ticket_id ---------------------------------------------------------------------------
-- The pair (ticket_id, conversation_id) is the FK, so a message can only point at a ticket of its
-- own conversation (and so of its own branch and customer). NULL = bot-only chat.
ALTER TABLE tickets ADD CONSTRAINT tickets_id_conversation_id_key UNIQUE (id, conversation_id);

ALTER TABLE messages
    ADD COLUMN ticket_id bigint,
    ADD COLUMN line_message_id text,
    ADD CONSTRAINT messages_ticket_id_conversation_id_fkey
        FOREIGN KEY (ticket_id, conversation_id) REFERENCES tickets (id, conversation_id) ON DELETE CASCADE,
    ADD CONSTRAINT messages_line_message_id_check
        CHECK (line_message_id IS NULL OR (sender_type = 'customer' AND char_length(line_message_id) BETWEEN 1 AND 64));

-- Existing rows: the rule the app used until now (app/repositories/tickets._ticket_at): the ticket
-- that was open in the conversation when the message was stored, both ends inclusive.
UPDATE messages m
SET ticket_id = (
    SELECT t.id FROM tickets t
    WHERE t.conversation_id = m.conversation_id
      AND t.opened_at <= m.created_at
      AND (t.closed_at IS NULL OR m.created_at <= t.closed_at)
    ORDER BY t.opened_at DESC, t.id DESC
    LIMIT 1);

UPDATE messages m
SET line_message_id = e.payload -> 'message' ->> 'id'
FROM line_raw_events e
WHERE e.id = m.raw_event_id
  AND m.sender_type = 'customer'
  AND char_length(e.payload -> 'message' ->> 'id') BETWEEN 1 AND 64;

-- a ticket's own messages (closed-ticket chat, unread count) and the FK's cascade
CREATE INDEX messages_ticket_idx ON messages (ticket_id, id) WHERE ticket_id IS NOT NULL;

-- ---- tickets.read_upto_message_id -----------------------------------------------------------------
-- A mark, not a relation (no FK): customer messages of the ticket with a larger id are unread.
-- NULL = nobody has opened the chat yet.
ALTER TABLE tickets ADD COLUMN read_upto_message_id bigint;

-- Existing rows from messages.read_at: just before the first unread customer message of the
-- ticket, or the newest message of the conversation when everything was read.
UPDATE tickets t
SET read_upto_message_id = COALESCE(
    (SELECT min(m.id) - 1 FROM messages m
     WHERE m.conversation_id = t.conversation_id AND m.sender_type = 'customer'
       AND m.read_at IS NULL AND m.created_at >= t.opened_at),
    (SELECT max(m.id) FROM messages m WHERE m.conversation_id = t.conversation_id));

-- ---- staff_users.branch_id ------------------------------------------------------------------------
-- Set at every login from AD: the branch whose ad_office_name = the person's AD office (NULL = no
-- such branch, e.g. head office). AD stays the source (DESIGN §1 "สาขาของพนักงาน"); `office` keeps
-- the AD text for the Admin page. Whether the branch is active is still checked when it is read.
ALTER TABLE staff_users ADD COLUMN branch_id bigint REFERENCES branches (id) ON DELETE SET NULL;

UPDATE staff_users u
SET branch_id = b.id
FROM branches b
WHERE b.ad_office_name = btrim(u.office);

CREATE INDEX staff_users_branch_idx ON staff_users (branch_id) WHERE branch_id IS NOT NULL;

-- ---- conversation status <=> live ticket ----------------------------------------------------------
-- conversations.status repeats what the live ticket says (bot = none, waiting = open,
-- human = assigned). It stays because it is the row every state change locks and the hot read of
-- sendGuard, but the database now refuses a commit that leaves the two apart. Deferred: both rows
-- change in one transaction (app/repositories/tickets.apply_state), the check runs at its end.
CREATE FUNCTION check_conversation_ticket_state() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    conv_id     bigint;
    conv_status text;
    live_status text;
    expected    text;
BEGIN
    IF TG_TABLE_NAME = 'conversations' THEN
        conv_id := NEW.id;
    ELSIF TG_OP = 'DELETE' THEN
        conv_id := OLD.conversation_id;
    ELSE
        conv_id := NEW.conversation_id;
    END IF;

    SELECT status INTO conv_status FROM conversations WHERE id = conv_id;
    IF NOT FOUND THEN
        RETURN NULL;  -- the conversation was deleted in this transaction (customer erased)
    END IF;
    SELECT status INTO live_status FROM tickets WHERE conversation_id = conv_id AND status <> 'closed';
    expected := CASE live_status WHEN 'open' THEN 'waiting' WHEN 'assigned' THEN 'human' ELSE 'bot' END;
    IF conv_status <> expected THEN
        RAISE EXCEPTION 'conversation % is "%" but its live ticket is %', conv_id, conv_status,
            COALESCE(live_status, 'none') USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER conversations_ticket_state
    AFTER INSERT OR UPDATE OF status ON conversations
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_conversation_ticket_state();

CREATE CONSTRAINT TRIGGER tickets_conversation_state
    AFTER INSERT OR DELETE OR UPDATE OF status, conversation_id ON tickets
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_conversation_ticket_state();

-- ---- length limits --------------------------------------------------------------------------------
-- LINE text is at most 5,000 characters and the staff API takes 1-5,000; the limit here is a guard
-- against runaway data, not a business rule. The app cuts error texts before it writes them.
ALTER TABLE messages
    ADD CONSTRAINT messages_text_length_check
        CHECK (char_length(text) <= 20000 AND char_length(text_redacted) <= 20000),
    ADD CONSTRAINT messages_send_error_length_check CHECK (char_length(send_error) <= 200);

ALTER TABLE line_raw_events
    ADD CONSTRAINT line_raw_events_error_length_check CHECK (char_length(error) <= 500);

-- ---- data_subject_requests ------------------------------------------------------------------------
-- One row per erased customer (scripts/erase_customer.py). It has no FK to line_users on purpose:
-- that row is gone. `subject_hash` = HMAC-SHA256 with PII_HASH_KEY over "line_user:<branch_id>:
-- <line_user_id>" (app/privacy/crypto.FieldCipher.subject_hash), so after a restore from an older
-- backup the same customers can be found and erased again without keeping their LINE user id.
-- `counts` holds numbers only (rows and files removed). Kept for good: it is the evidence.
CREATE TABLE data_subject_requests (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    branch_id    bigint NOT NULL REFERENCES branches (id),
    subject_hash bytea NOT NULL CHECK (octet_length(subject_hash) = 32),
    request_type text NOT NULL CHECK (request_type IN ('erase')),
    requested_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    handled_by   bigint REFERENCES staff_users (id),   -- NULL = run from the command line
    counts       jsonb NOT NULL DEFAULT '{}'::jsonb,
    note         text CHECK (char_length(note) <= 500)  -- e.g. the request's reference number; no customer data
);
CREATE INDEX data_subject_requests_subject_idx ON data_subject_requests (subject_hash);
