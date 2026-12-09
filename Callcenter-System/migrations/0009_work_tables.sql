-- 0009: work in progress moves out of the fact tables (DESIGN §4 "0009").
--
-- Until now line_raw_events was both the stored event and the job (claimed_at, attempts, reply
-- token), and messages was both the chat line and the send job (line_payload, lease, attempts) and
-- the read mark. Now:
--
--   facts (written once, removed by retention)     line_raw_events, messages
--   work (a row lives only until the work ends)    event_jobs, outbound_deliveries
--
--   event_jobs             one row per stored event the worker has not finished. Finished = the
--                          result is written once to line_raw_events (process_status, processed_at,
--                          error) and the job row is deleted.
--   outbound_deliveries    one row per outbound message that is not settled yet, with the LINE
--                          message objects to send. Settled (sent / failed / dropped) = the result
--                          is written to messages.send_status and the row is deleted.
--
-- Also here: indexes for the retention pass of the sweeper (app/services/ticket_sweeper.py).

-- ---- event_jobs -----------------------------------------------------------------------------------
-- branch, customer, payload and arrival order come from line_raw_events by the key; they are not
-- repeated here. Oldest first = smallest raw_event_id (ids are given in arrival order).
CREATE TABLE event_jobs (
    raw_event_id           bigint PRIMARY KEY REFERENCES line_raw_events (id) ON DELETE CASCADE,
    status                 text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing')),
    claimed_at             timestamptz,             -- lease of the worker running it
    attempts               integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error             text CHECK (char_length(last_error) <= 500),
    reply_token            text,                    -- used once, gone with the row
    reply_token_expires_at timestamptz,
    CHECK ((status = 'processing') = (claimed_at IS NOT NULL)),
    CHECK (reply_token IS NULL OR reply_token_expires_at IS NOT NULL)
);

INSERT INTO event_jobs (raw_event_id, status, claimed_at, attempts, last_error, reply_token, reply_token_expires_at)
SELECT id, process_status,
       CASE WHEN process_status = 'processing' THEN COALESCE(claimed_at, now()) END,
       attempts, left(error, 500), reply_token, reply_token_expires_at
FROM line_raw_events
WHERE process_status IN ('pending', 'processing');

-- line_raw_events keeps the result only. process_status NULL = still in event_jobs.
DROP INDEX line_raw_events_pending_idx;
DROP INDEX line_raw_events_received_idx;

ALTER TABLE line_raw_events
    DROP CONSTRAINT line_raw_events_process_status_check,
    ALTER COLUMN process_status DROP DEFAULT,
    ALTER COLUMN process_status DROP NOT NULL;

UPDATE line_raw_events
SET process_status = NULL, processed_at = NULL, error = NULL
WHERE process_status IN ('pending', 'processing');

ALTER TABLE line_raw_events
    DROP COLUMN claimed_at,
    DROP COLUMN attempts,
    DROP COLUMN reply_token,             -- its CHECK goes with it
    DROP COLUMN reply_token_expires_at,
    DROP COLUMN purged_at,               -- retention deletes the row (messages.raw_event_id: SET NULL)
    ADD CONSTRAINT line_raw_events_process_status_check
        CHECK (process_status IN ('done', 'failed', 'skipped', 'coalesced')),
    ADD CONSTRAINT line_raw_events_processed_check
        CHECK ((process_status IS NULL) = (processed_at IS NULL));

-- retention: events older than 90 days
CREATE INDEX line_raw_events_received_idx ON line_raw_events (received_at);

-- ---- outbound_deliveries --------------------------------------------------------------------------
-- Where to send (branch, LINE user) and when it was stored come from messages / conversations /
-- line_users by the key.
CREATE TABLE outbound_deliveries (
    message_id   bigint PRIMARY KEY REFERENCES messages (id) ON DELETE CASCADE,
    -- the LINE message objects exactly as they will be sent (quick replies included), so a retry
    -- sends the same thing
    line_payload jsonb NOT NULL,
    claimed_at   timestamptz,                       -- lease of the sender that is delivering it
    attempts     smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0)
);

INSERT INTO outbound_deliveries (message_id, line_payload, claimed_at, attempts)
SELECT id, line_payload, send_claimed_at, send_attempts
FROM messages
WHERE send_status IS NULL AND sender_type <> 'customer'
  AND line_payload IS NOT NULL AND anonymized_at IS NULL;

DROP INDEX messages_outbox_idx;
DROP INDEX messages_unread_idx;

ALTER TABLE messages
    DROP CONSTRAINT messages_check1,     -- customer rows: no send state, no payload, not an AI answer
    DROP CONSTRAINT messages_check2,     -- outbound rows had to keep their payload
    DROP COLUMN line_payload,
    DROP COLUMN send_claimed_at,
    DROP COLUMN send_attempts,
    DROP COLUMN read_at,                 -- replaced by tickets.read_upto_message_id (0008)
    ADD CONSTRAINT messages_customer_check
        CHECK (sender_type <> 'customer' OR (send_status IS NULL AND NOT ai_answer));

-- retention: message text older than 12 months. Partial on purpose: a row leaves the index when
-- its text is emptied, so the pass never reads what it already handled.
CREATE INDEX messages_retention_idx ON messages (created_at) WHERE anonymized_at IS NULL;
