-- 0019: login_attempts, the wrong-password counter shared by every Core API machine (DESIGN S14,
-- docs/TEST_CASES.md C-05; before this it lived in each process's memory: 2 machines = 10 tries
-- reached AD instead of 5, a restart cleared it, and 20 tries at once all reached AD).
--
-- One row = one password sent to AD for an account that has not logged in since (app/auth/throttle.py):
-- written BEFORE AD is asked (so tries at once are counted), kept when the password was wrong,
-- removed when AD did not answer, and every row of the account removed on a good password.
-- Rows older than LOGIN_WINDOW_MINUTES are deleted on the next try of that account and by the
-- sweeper (data retention), so the table only ever holds the last few minutes.
--
-- Staff data, not customer data. Holds no password, no user name, no IP: only sha256 of the
-- account key "user:DOMAIN\name" (app/auth/throttle.py user_key) and the time.

CREATE TABLE login_attempts (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_hash bytea NOT NULL CHECK (octet_length(account_hash) = 32),
    at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX login_attempts_account_at ON login_attempts (account_hash, at);
CREATE INDEX login_attempts_at ON login_attempts (at);

COMMENT ON TABLE login_attempts IS
    'wrong-password counter for every machine (0019): sha256 of the account key + time; last LOGIN_WINDOW_MINUTES only';
COMMENT ON COLUMN login_attempts.account_hash IS
    'sha256 of user_key() = "user:DOMAIN\\name" (lower case); never the name or the password';
