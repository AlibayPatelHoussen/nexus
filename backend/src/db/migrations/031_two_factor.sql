-- Double authentication, for the accounts that switch it on (Réglages › Double authentification):
-- a code from an authenticator app is asked after the password
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS totp_secret     TEXT,
  ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS totp_last_step  BIGINT,
  ADD COLUMN IF NOT EXISTS recovery_codes  TEXT[] NOT NULL DEFAULT '{}';

-- Sign-in journal: the password was right, but not the code (« badcode »), or none was given (« code »)
ALTER TABLE login_events DROP CONSTRAINT IF EXISTS login_events_reason_check;
ALTER TABLE login_events ADD CONSTRAINT login_events_reason_check
  CHECK (reason IN ('ok', 'password', 'unknown', 'expired', 'code', 'badcode'));
