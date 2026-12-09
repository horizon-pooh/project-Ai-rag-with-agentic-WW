-- 0003: customers, conversations, messages, tickets, ticket timeline (DESIGN §3, §4 "0003", §5)
-- Rules kept here (STRUCTURE_UX §9.1):
--   #6  every customer table carries branch_id, and FKs between customer tables use the pair
--       (id, branch_id), so a row can never point at another branch's data
--   #7  ticket_events is append-only (forbid_update from 0001)
--   #8  outbound messages are stored before they are sent (send_status NULL = not sent yet),
--       dedupe_key makes every insert safe to repeat
--   #10 line_users is the root of customer data: deleting a row there removes its
--       conversations, messages, tickets and ticket_events by CASCADE
--       (line_raw_events and MinIO files are removed separately)
-- Not here yet: ai_runs (AI client step; app/repositories/tickets.cancel_ai_runs is the hook),
-- conversation_state (AI memory: a closed conversation is the "cleared memory", see below),
-- attachments, line_consents, data_subject_requests.

-- ---- line_users: one row per LINE user per branch OA --------------------------------------
CREATE TABLE line_users (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    branch_id      bigint NOT NULL REFERENCES branches (id),
    line_user_id   text NOT NULL,                   -- source.userId (differs per LINE Provider)
    -- AES-256-GCM blobs from app/privacy/crypto.py; AAD = "line_users:{branch_id}:{line_user_id}:name|phone"
    name_enc       bytea,                           -- LINE displayName, not fetched yet (NULL)
    phone_masked   text,                            -- "065-xxx-xxxx": shown to staff without decrypting
    phone_enc      bytea,                           -- full phone, decrypted for admins only
    phone_hash     bytea,                           -- HMAC-SHA256 (own key): exact phone search
    key_version    smallint,                        -- key that sealed name_enc / phone_enc
    unreachable_at timestamptz,                     -- unfollow/block seen; cleared on follow
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (branch_id, line_user_id),
    UNIQUE (id, branch_id),                         -- target of the composite FKs below
    -- the three phone columns are written together (DESIGN §5)
    CHECK ((phone_enc IS NULL) = (phone_hash IS NULL) AND (phone_enc IS NULL) = (phone_masked IS NULL)),
    CHECK ((name_enc IS NULL AND phone_enc IS NULL) OR key_version IS NOT NULL)
);
CREATE INDEX line_users_phone_hash_idx ON line_users (phone_hash) WHERE phone_hash IS NOT NULL;

-- ---- conversations: one AI session / handoff cycle ------------------------------------------
-- At most one live (closed_at IS NULL) conversation per customer. It is closed when the customer
-- was silent > 3 h while `bot` (DESIGN §3 "กฎ 3 ชม.") or when its ticket closes ("ล้างความจำแชท":
-- the next message opens a new conversation, so the AI never sees the old chat).
CREATE TABLE conversations (
    id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    branch_id            bigint NOT NULL,
    user_id              bigint NOT NULL,           -- line_users.id
    status               text NOT NULL DEFAULT 'bot' CHECK (status IN ('bot', 'waiting', 'human')),
    opened_at            timestamptz NOT NULL DEFAULT now(),
    last_user_message_at timestamptz,
    closed_at            timestamptz,
    close_reason         text CHECK (close_reason IN ('session_expired', 'ticket_closed')),
    UNIQUE (id, branch_id),
    FOREIGN KEY (user_id, branch_id) REFERENCES line_users (id, branch_id) ON DELETE CASCADE,
    CHECK ((closed_at IS NULL) = (close_reason IS NULL)),
    CHECK (closed_at IS NULL OR status = 'bot')     -- only a conversation without an open ticket ends
);
CREATE UNIQUE INDEX conversations_one_live_idx ON conversations (user_id) WHERE closed_at IS NULL;
-- the 3-hour sweep
CREATE INDEX conversations_bot_live_idx ON conversations ((COALESCE(last_user_message_at, opened_at)))
    WHERE closed_at IS NULL AND status = 'bot';

-- ---- tickets ----------------------------------------------------------------------------------
CREATE TABLE tickets (
    id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    branch_id              bigint NOT NULL,
    conversation_id        bigint NOT NULL,
    status                 text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assigned', 'closed')),
    handoff_reason         text NOT NULL CHECK (handoff_reason IN ('menu', 'keyword', 'ai_failure')),
    assignee_id            bigint REFERENCES staff_users (id),  -- kept after close: who handled it
    opened_at              timestamptz NOT NULL DEFAULT now(),
    assigned_at            timestamptz,
    closed_at              timestamptz,
    closed_by              bigint REFERENCES staff_users (id),  -- NULL = customer or system
    close_reason           text CHECK (close_reason IN ('user_resumed', 'staff_closed', 'timeout')),
    close_disposition      text,                     -- key from staff_tickets.DISPOSITIONS
    unreachable            boolean NOT NULL DEFAULT false,
    overdue_notified_at    timestamptz,              -- ticket_overdue sent to the web (once)
    waiting_notice_sent_at timestamptz,              -- "ยังรออยู่" sent to the customer (once)
    last_activity_at       timestamptz NOT NULL DEFAULT now(),  -- ticket_timeout_minutes counts from here
    UNIQUE (id, branch_id),
    FOREIGN KEY (conversation_id, branch_id) REFERENCES conversations (id, branch_id) ON DELETE CASCADE,
    CHECK (status <> 'assigned' OR (assignee_id IS NOT NULL AND assigned_at IS NOT NULL)),
    CHECK (status <> 'open' OR assignee_id IS NULL),
    CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
    CHECK ((status = 'closed') = (close_reason IS NOT NULL)),
    CHECK (close_reason IS DISTINCT FROM 'staff_closed' OR (closed_by IS NOT NULL AND close_disposition IS NOT NULL))
);
-- DESIGN §4: one ticket that is not closed per conversation (second RequestStaff cannot open another)
CREATE UNIQUE INDEX tickets_one_live_idx ON tickets (conversation_id) WHERE status <> 'closed';
CREATE INDEX tickets_inbox_idx ON tickets (branch_id, status, opened_at);
CREATE INDEX tickets_assignee_idx ON tickets (assignee_id) WHERE status = 'assigned';
CREATE INDEX tickets_closed_idx ON tickets (branch_id, closed_at DESC) WHERE status = 'closed';

-- ---- messages: inbound and outbound, original + redacted text ---------------------------------
CREATE TABLE messages (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    branch_id       bigint NOT NULL,
    conversation_id bigint NOT NULL,
    sender_type     text NOT NULL CHECK (sender_type IN ('customer', 'bot', 'staff')),
    sender_staff_id bigint REFERENCES staff_users (id),
    message_type    text NOT NULL DEFAULT 'text',   -- LINE message type: text, image, sticker...
    text            text,                           -- original: staff only (STRUCTURE_UX §9.1 #3)
    text_redacted   text,                           -- for the AI and logs
    -- outbound only: the LINE message objects exactly as they will be sent (quick replies included),
    -- so a retry sends the same thing
    line_payload    jsonb,
    ai_answer       boolean NOT NULL DEFAULT false, -- dropped by sendGuard once staff handles the chat
    -- outbound: NULL = not sent yet; 'dropped' = sendGuard refused (kill switch, staff took over)
    send_status     text CHECK (send_status IN ('sent', 'failed', 'dropped')),
    send_error      text,                           -- short reason, never message text
    send_claimed_at timestamptz,                    -- lease of the sender that is delivering it
    send_attempts   smallint NOT NULL DEFAULT 0,
    sent_at         timestamptz,
    dedupe_key      text NOT NULL UNIQUE,           -- "in:<raw_event_id>", "echo:<raw_event_id>", ...
    raw_event_id    bigint REFERENCES line_raw_events (id) ON DELETE SET NULL,
    read_at         timestamptz,                    -- customer messages: first staff fetch
    anonymized_at   timestamptz,                    -- 12-month retention empties text columns
    created_at      timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (conversation_id, branch_id) REFERENCES conversations (id, branch_id) ON DELETE CASCADE,
    CHECK ((sender_type = 'staff') = (sender_staff_id IS NOT NULL)),
    CHECK (sender_type <> 'customer' OR (send_status IS NULL AND line_payload IS NULL AND NOT ai_answer)),
    CHECK (sender_type = 'customer' OR line_payload IS NOT NULL OR anonymized_at IS NOT NULL)
);
CREATE INDEX messages_conversation_idx ON messages (conversation_id, id);
-- outbox: what is still to be sent
CREATE INDEX messages_outbox_idx ON messages (created_at)
    WHERE send_status IS NULL AND sender_type <> 'customer';
-- unread customer messages per conversation
CREATE INDEX messages_unread_idx ON messages (conversation_id)
    WHERE sender_type = 'customer' AND read_at IS NULL;
CREATE INDEX messages_raw_event_idx ON messages (raw_event_id) WHERE raw_event_id IS NOT NULL;

-- ---- ticket_events: append-only timeline -------------------------------------------------------
CREATE TABLE ticket_events (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    branch_id  bigint NOT NULL,
    ticket_id  bigint NOT NULL,
    type       text NOT NULL CHECK (type IN (
                   'opened', 'claimed', 'released', 'closed', 'unreachable',
                   'phone_revealed', 'send_failed', 'overdue')),
    actor_type text NOT NULL CHECK (actor_type IN ('customer', 'staff', 'system')),
    actor_id   bigint REFERENCES staff_users (id),
    at         timestamptz NOT NULL DEFAULT now(),
    meta       jsonb NOT NULL DEFAULT '{}'::jsonb,  -- ids and keys only (reason, disposition, message_id)
    FOREIGN KEY (ticket_id, branch_id) REFERENCES tickets (id, branch_id) ON DELETE CASCADE,
    CHECK ((actor_type = 'staff') = (actor_id IS NOT NULL))
);
CREATE INDEX ticket_events_ticket_idx ON ticket_events (ticket_id, id);
CREATE TRIGGER ticket_events_append_only
    BEFORE UPDATE ON ticket_events
    FOR EACH ROW EXECUTE FUNCTION forbid_update();
