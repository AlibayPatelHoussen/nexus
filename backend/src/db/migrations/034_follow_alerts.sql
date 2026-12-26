-- Automatic downloads are one per title, the same for every account (the same storage): each account
-- that did not switch it on chooses whether it is told when the new episodes / chapters are downloaded
-- (« Me prévenir »; whoever switched it on always is)
CREATE TABLE IF NOT EXISTS follow_alerts (
  follow_id  UUID NOT NULL REFERENCES follows(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (follow_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_follow_alerts_user ON follow_alerts(user_id);

