-- 0004: customer images (STRUCTURE_UX §9.3) + indexes for the customer history page
-- (API_CONTRACT "Customer history": GET /api/tickets/{id}/messages pages through every
-- conversation of one line_users row).
--
-- Files are NOT in Postgres: app/services/attachments.py keeps them in an AttachmentStore
-- (local disk under ATTACHMENTS_DIR for now, MinIO later). This table holds what we know about
-- each file. storage_key = {branch_slug}/{yyyy}/{mm}/{uuid}.{ext}: never a name or LINE user id.
-- Deleting a customer (line_users) removes these rows by CASCADE, not the files: the file
-- delete is a separate job (STRUCTURE_UX §9.1 #10).

-- STRUCTURE_UX §9.1 #6: FKs between customer tables use (id, branch_id). messages had no such
-- pair yet (0003); id is already unique, so this only adds the target for the FK below.
ALTER TABLE messages ADD CONSTRAINT messages_id_branch_id_key UNIQUE (id, branch_id);

CREATE TABLE attachments (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    message_id      bigint NOT NULL,
    branch_id       bigint NOT NULL,
    storage_key     text UNIQUE,                       -- NULL until the file is stored
    content_type    text CHECK (content_type IN ('image/jpeg', 'image/png', 'image/gif', 'image/webp')),
    size_bytes      integer CHECK (size_bytes >= 0),
    sha256          bytea CHECK (octet_length(sha256) = 32),  -- damaged file check, duplicate images
    -- pending = still to download from LINE (worker at once, then the sweeper for up to 1 h)
    -- ready = stored · failed = LINE no longer had it / not an allowed image / too large / external
    -- expired = removed after expires_at (file deleted, deleted_at set)
    status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed', 'expired')),
    error           text CHECK (length(error) <= 200),  -- short reason, never file contents
    attempts        smallint NOT NULL DEFAULT 0,
    last_attempt_at timestamptz,                        -- lease of the downloader working on it
    expires_at      timestamptz NOT NULL DEFAULT (now() + interval '90 days'),
    created_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz,
    FOREIGN KEY (message_id, branch_id) REFERENCES messages (id, branch_id) ON DELETE CASCADE,
    CHECK (status <> 'ready'
           OR (storage_key IS NOT NULL AND content_type IS NOT NULL AND size_bytes IS NOT NULL AND sha256 IS NOT NULL)),
    CHECK ((status = 'expired') = (deleted_at IS NOT NULL))
);
-- one image per LINE message: the worker and the backfill can both try, the first row wins
CREATE UNIQUE INDEX attachments_message_idx ON attachments (message_id);
-- sweeper: pending downloads to retry
CREATE INDEX attachments_pending_idx ON attachments (created_at) WHERE status = 'pending';
-- sweeper: 90-day retention
CREATE INDEX attachments_expiry_idx ON attachments (expires_at) WHERE deleted_at IS NULL;

-- Customer history: every conversation of one customer (the FK (user_id, branch_id) of 0003 has
-- no index), and the tickets of the conversations on a page.
CREATE INDEX conversations_user_idx ON conversations (user_id, id);
CREATE INDEX tickets_conversation_idx ON tickets (conversation_id, id);
