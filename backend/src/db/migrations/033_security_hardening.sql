-- Security audit (December 2026)
-- A device is known by the random id its browser keeps (httpOnly cookie), no longer by its User-Agent:
-- the journal keeps the id's hash. Sign-ins of before count by their User-Agent for 30 days more.
ALTER TABLE login_events ADD COLUMN IF NOT EXISTS device_key VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_login_events_device ON login_events(user_id, device_key) WHERE device_key IS NOT NULL;
INSERT INTO app_settings (key, value) VALUES ('device_cookie_since', to_jsonb(NOW())) ON CONFLICT (key) DO NOTHING;

-- Push subscriptions without a device session (from before sessions existed) outlived every sign-out:
-- open devices subscribe again on their own
DELETE FROM push_subscriptions WHERE session_id IS NULL;
