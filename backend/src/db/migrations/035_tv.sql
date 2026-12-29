-- The app for televisions (app-tv/): a television signed in by a code typed on the phone is a device
-- session like the others, plus this row (it only opens the media and the IPTV, whatever the account)
CREATE TABLE IF NOT EXISTS tv_devices (
  session_id  UUID PRIMARY KEY REFERENCES refresh_tokens(id) ON DELETE CASCADE,
  platform    VARCHAR(20) NOT NULL,
  name        VARCHAR(60),
  model       VARCHAR(60),
  app_version VARCHAR(20),
  caps        JSONB,        -- what it can play (services/tv/caps.ts), said at each start
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- What an account chose on its televisions: the sound, the language of a series, its subtitles
CREATE TABLE IF NOT EXISTS tv_choices (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key        VARCHAR(120) NOT NULL,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, key)
);
