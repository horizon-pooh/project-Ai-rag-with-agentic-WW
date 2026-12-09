-- 0006: when the customer's LINE profile name was last asked for (DESIGN §5, API_CONTRACT TicketSummary)
-- The worker fetches only the LINE displayName (GET /v2/bot/profile/{userId}) and stores it sealed in
-- the existing line_users.name_enc (0003; AAD ":name", same key_version as phone_enc). Nothing else
-- from the profile is fetched or stored: no picture, status message or language (owner's decision
-- 2026-11-05, PDPA data minimisation). The name is removed with its line_users row like the phone.
--
-- profile_status of the last attempt:
--   ok         LINE gave the profile (name_enc = that name, or NULL when the name was blank)
--   not_found  LINE answered 404: not a friend of the OA / blocked it; an earlier name is kept
--   error      network, 429, 5xx, other answers; an earlier name is kept
-- Refresh (app/services/customer_profiles.py): never checked, or ok older than 7 days, or
-- not_found / error older than 1 hour.

ALTER TABLE line_users
    ADD COLUMN profile_checked_at timestamptz,
    ADD COLUMN profile_status     text CHECK (profile_status IN ('ok', 'not_found', 'error')),
    ADD CONSTRAINT line_users_profile_check CHECK ((profile_checked_at IS NULL) = (profile_status IS NULL));

-- scripts/backfill_profiles.py: customers never checked
CREATE INDEX line_users_profile_unchecked_idx ON line_users (id) WHERE profile_checked_at IS NULL;
