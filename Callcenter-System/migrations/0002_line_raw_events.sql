-- 0002: raw LINE webhook events (DESIGN §4.3)
-- Stored before answering 200 (STRUCTURE_UX §9.1 #2). Dedupe by webhookEventId.
-- This table is also the work queue (no job-queue library, DESIGN §1).

CREATE TABLE line_raw_events (
    id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    branch_id              bigint NOT NULL REFERENCES branches (id),
    webhook_event_id       text NOT NULL UNIQUE,
    line_user_id           text,                   -- source.userId; NULL for events without a user
    event_type             text NOT NULL,          -- message, postback, follow, unfollow, ...
    -- the event as received, minus replyToken (kept in its own column, used once, then cleared)
    payload                jsonb NOT NULL CHECK (NOT (payload ? 'replyToken')),
    occurred_at            timestamptz NOT NULL,   -- event.timestamp
    received_at            timestamptz NOT NULL DEFAULT now(),
    process_status         text NOT NULL DEFAULT 'pending'
        CHECK (process_status IN ('pending', 'processing', 'done', 'failed', 'skipped', 'coalesced')),
    claimed_at             timestamptz,
    processed_at           timestamptz,
    attempts               integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    error                  text,
    reply_token            text,
    reply_token_expires_at timestamptz,
    purged_at              timestamptz,            -- payload emptied by the 90-day retention job
    CHECK (reply_token IS NULL OR reply_token_expires_at IS NOT NULL)
);

-- worker pick-up and the per-customer queue/coalescing (DESIGN §3)
CREATE INDEX line_raw_events_pending_idx ON line_raw_events (branch_id, line_user_id, received_at)
    WHERE process_status IN ('pending', 'processing');
-- data-subject requests and per-customer lookups (DESIGN §4.3)
CREATE INDEX line_raw_events_user_idx ON line_raw_events (line_user_id);
-- retention sweep
CREATE INDEX line_raw_events_received_idx ON line_raw_events (received_at) WHERE purged_at IS NULL;
