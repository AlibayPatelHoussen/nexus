-- IPTV: what each stream answered when it was last asked (the pictures themselves, not the playlist only).
-- stream_key = md5 of its address (the address may hold a subscription's name and password).
CREATE TABLE IF NOT EXISTS iptv_stream_checks (
  stream_key  TEXT PRIMARY KEY,
  status      TEXT NOT NULL CHECK (status IN ('unknown', 'online', 'offline')),
  reason      TEXT,
  checked_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_iptv_stream_checks_age ON iptv_stream_checks(checked_at);

-- The checks made before this one stopped at the playlist: every channel is asked again, the last state shown meanwhile
UPDATE iptv_channels SET checked_at = NULL WHERE mine_rank IS NULL AND checked_at IS NOT NULL;
