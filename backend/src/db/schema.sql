-- ═══════════════════════════════════════════════════════
-- NEXUS — Database Schema
-- ═══════════════════════════════════════════════════════

-- Extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm"; -- fuzzy search

-- Text as searches compare it: no accents, case or punctuation (« L'Été » → « l ete »), see 029_search.sql
CREATE OR REPLACE FUNCTION nexus_fold(t text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $fold$
  SELECT btrim(regexp_replace(
    translate(
      replace(replace(replace(lower(replace(replace(t, 'Œ', 'oe'), 'Æ', 'ae')), 'œ', 'oe'), 'æ', 'ae'), 'ß', 'ss'),
      'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĨĩĪīĬĭĮįİĴĵĶķĹĺĻļĽľŃńŅņŇňŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽžƠơƯưǍǎǏǐǑǒǓǔǕǖǗǘǙǚǛǜǞǟǠǡǦǧǨǩǪǫǬǭǰǴǵǸǹǺǻȀȁȂȃȄȅȆȇȈȉȊȋȌȍȎȏȐȑȒȓȔȕȖȗȘșȚțȞȟȦȧȨȩȪȫȬȭȮȯȰȱȲȳøØđĐłŁıħĦŧŦƀ',
      'aaaaaaceeeeiiiinooooouuuuyaaaaaaceeeeiiiinooooouuuuyyaaaaaaccccccccddeeeeeeeeeegggggggghhiiiiiiiiijjkkllllllnnnnnnoooooorrrrrrssssssssttttuuuuuuuuuuuuwwyyyzzzzzzoouuaaiioouuuuuuuuuuaaaaggkkoooojggnnaaaaaaeeeeiiiioooorrrruuuusstthhaaeeooooooooyyooddllihhttb'),
    '[^[:alnum:]]+', ' ', 'g'))
$fold$;

-- ─── USERS ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  username    VARCHAR(50)  UNIQUE NOT NULL,
  email       VARCHAR(255) UNIQUE,  -- NULL: made without one, the account signs in with its name
  password    VARCHAR(255) NOT NULL,
  role        VARCHAR(20)  NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  avatar_url  VARCHAR(500),
  theme       VARCHAR(10)  NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark', 'light')),
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  last_login  TIMESTAMPTZ,
  -- In every token: changing the password (or « Déconnecter tous les appareils ») increases
  -- it, which ends every other session of the account at once
  session_version INTEGER NOT NULL DEFAULT 1,
  expires_at  TIMESTAMPTZ,          -- account opened for a limited time (NULL: no limit)
  -- What a « user » account opens: media (films, series, animes, manga, downloads) and/or IPTV
  can_media   BOOLEAN NOT NULL DEFAULT TRUE,
  can_iptv    BOOLEAN NOT NULL DEFAULT TRUE,
  -- Double authentication (services/twoFactor.ts): on once totp_enabled_at is set
  totp_secret     TEXT,             -- the authenticator app's key, encrypted
  totp_enabled_at TIMESTAMPTZ,
  totp_last_step  BIGINT,           -- half-minute of the last code taken: a code only serves once
  recovery_codes  TEXT[] NOT NULL DEFAULT '{}',  -- SHA-256 of the ones not used yet
  CONSTRAINT users_some_access CHECK (can_media OR can_iptv)
);

-- ─── SESSIONS (refresh tokens): one per signed-in device ─
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token       VARCHAR(500) UNIQUE NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  session_version INTEGER NOT NULL DEFAULT 1,
  user_agent  VARCHAR(400),
  device      VARCHAR(80),           -- « iPhone · Safari »
  ip          VARCHAR(64),
  location    VARCHAR(160),          -- « Lyon, Auvergne-Rhône-Alpes, France » (Cloudflare headers)
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);

-- ─── TELEVISIONS (app-tv/) ────────────────────────────
-- A television signed in by a code typed on the phone (services/tv/login.ts): a device session like the
-- others, plus this row (it only opens the media and the IPTV, whatever the account)
CREATE TABLE IF NOT EXISTS tv_devices (
  session_id  UUID PRIMARY KEY REFERENCES refresh_tokens(id) ON DELETE CASCADE,
  platform    VARCHAR(20) NOT NULL,    -- roku, android, web (LG and Samsung)
  name        VARCHAR(60),             -- « Salon »
  model       VARCHAR(60),             -- « Roku Express 4K »
  app_version VARCHAR(20),
  caps        JSONB,                   -- what it can play (services/tv/caps.ts), said at each start
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- What an account chose on its televisions (services/tv/choices.ts): the sound (sound, track:<title>), the
-- language of a series (lang:<title>), a film's version (version:<title>), subtitles (subs:<folder>:<sound>)
CREATE TABLE IF NOT EXISTS tv_choices (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key        VARCHAR(120) NOT NULL,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, key)
);

-- ─── SIGN-IN JOURNAL (kept 180 days) ─────────────────
CREATE TABLE IF NOT EXISTS login_events (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  username    VARCHAR(255) NOT NULL,   -- as typed (unknown names too)
  success     BOOLEAN NOT NULL,
  -- code: right password, the double authentication's code was asked and never came; badcode: it was wrong
  reason      VARCHAR(10) NOT NULL CHECK (reason IN ('ok', 'password', 'unknown', 'expired', 'code', 'badcode')),
  new_device  BOOLEAN NOT NULL DEFAULT FALSE,
  device      VARCHAR(80),
  user_agent  VARCHAR(400),
  ip          VARCHAR(64),
  location    VARCHAR(160),
  -- hash of the browser's own id (httpOnly cookie): what makes a device known
  device_key  VARCHAR(64),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_login_events_created ON login_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_events_user    ON login_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_events_device  ON login_events(user_id, device_key) WHERE device_key IS NOT NULL;

-- ─── MEDIA ITEMS ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS media_items (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  type            VARCHAR(20) NOT NULL CHECK (type IN ('film', 'serie', 'anime', 'manga', 'webtoon', 'youtube')),
  title           VARCHAR(500) NOT NULL,
  original_title  VARCHAR(500),
  file_path       VARCHAR(1000) NOT NULL UNIQUE,

  -- External API IDs
  tmdb_id         INTEGER,
  tmdb_kind       VARCHAR(5),      -- 'movie' | 'tv': TMDB catalogue of tmdb_id (NULL: by type; an anime film is 'movie')
  anilist_id      INTEGER,
  meta_checked_at TIMESTAMPTZ,     -- anime: last AniList / TMDB match by the scanner (NULL: to look up again);
                                   -- film, series: its match was checked against its file name (NULL: not yet)
  mangadex_id     VARCHAR(100),
  match_manual    BOOLEAN NOT NULL DEFAULT FALSE,   -- manga: the work chosen by an admin (« Pas le bon titre ? »), never looked up again
  origin          VARCHAR(10),     -- manga: 'manga' | 'manhwa' | 'manhua' | 'comics' (NULL: not looked up yet)
  webtoon         BOOLEAN NOT NULL DEFAULT FALSE,   -- manga read as a long vertical strip
  books_checked_at TIMESTAMPTZ,    -- comics: last Google Books lookup by ISBN (synopsis; NULL: to look up)
  gcd_checked_at  TIMESTAMPTZ,     -- comics: last Grand Comics Database lookup (genres; NULL: to look up)
  mal_id          INTEGER,
  imdb_id         VARCHAR(16),     -- from TMDB external_ids

  -- Metadata
  overview        TEXT,
  poster_path     VARCHAR(500),
  backdrop_path   VARCHAR(500),
  key_art_path    VARCHAR(500),    -- textless poster (TMDB /images), billboard on iPhone
  logo_path       VARCHAR(500),    -- title logo (transparent PNG)
  hero_backdrop_path VARCHAR(500), -- textless backdrop, full resolution
  artwork_checked_at TIMESTAMPTZ,
  genres          TEXT[],
  year            INTEGER,
  rating          DECIMAL(3,1),
  vote_count      INTEGER,
  imdb_rating     DECIMAL(3,1),    -- IMDb dataset title.ratings (daily)
  imdb_votes      INTEGER,
  imdb_checked_at TIMESTAMPTZ,     -- last TMDB external_ids lookup
  status          VARCHAR(50),
  language        VARCHAR(10),

  -- File info
  file_size       BIGINT,
  duration        INTEGER, -- seconds
  mime_type       VARCHAR(100),
  channel         VARCHAR(300),   -- YouTube videos
  -- Films: another file of the same film (same TMDB id: VF from one site, VOSTFR from another…) points to
  -- the title shown (one card, « Version » to choose); NULL: the title itself (services/filmVersions.ts)
  version_of      UUID REFERENCES media_items(id) ON DELETE SET NULL,

  -- Timestamps
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_scanned    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_media_type     ON media_items(type);
CREATE INDEX IF NOT EXISTS idx_media_tmdb     ON media_items(tmdb_id);
CREATE INDEX IF NOT EXISTS idx_media_imdb     ON media_items(imdb_id);
CREATE INDEX IF NOT EXISTS idx_media_anilist  ON media_items(anilist_id);
CREATE INDEX IF NOT EXISTS idx_media_title    ON media_items USING gin(title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_media_title_fold ON media_items USING gin ((replace(nexus_fold(title), ' ', '')) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_media_version_of ON media_items(version_of) WHERE version_of IS NOT NULL;

-- ─── EPISODES (séries & animes) ──────────────────────
CREATE TABLE IF NOT EXISTS episodes (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  media_item_id   UUID NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  season          INTEGER,
  episode_number  INTEGER NOT NULL,
  title           VARCHAR(500),
  overview        TEXT,
  file_path       VARCHAR(1000) NOT NULL,
  file_size       BIGINT,
  duration        INTEGER,
  thumbnail_path  VARCHAR(500),
  air_date        DATE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- The VF and the VOSTFR of an episode (same season, same number) are one episode: the other file
  -- points to the one shown (services/episodeVersions.ts); NULL: the episode itself
  version_of      UUID REFERENCES episodes(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_episodes_media ON episodes(media_item_id);
CREATE INDEX IF NOT EXISTS idx_episodes_version_of ON episodes(version_of) WHERE version_of IS NOT NULL;
DO $$ BEGIN
  ALTER TABLE episodes ADD CONSTRAINT episodes_file_path_key UNIQUE (file_path);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

-- ─── CHAPTERS (manga & webtoon) ──────────────────────
CREATE TABLE IF NOT EXISTS chapters (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  media_item_id   UUID NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  chapter_number  DECIMAL(6,1) NOT NULL,
  title           VARCHAR(500),
  folder_path     VARCHAR(1000) NOT NULL UNIQUE,
  page_count      INTEGER,
  language        VARCHAR(40),  -- version folder: VF, VOSTFR, VF Noir et blanc…
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chapters_media ON chapters(media_item_id);

-- ─── WATCH HISTORY ───────────────────────────────────
CREATE TABLE IF NOT EXISTS watch_history (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_item_id   UUID NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  episode_id      UUID REFERENCES episodes(id) ON DELETE CASCADE,
  progress        INTEGER NOT NULL DEFAULT 0, -- seconds watched
  duration        INTEGER, -- total duration
  completed       BOOLEAN NOT NULL DEFAULT FALSE,
  dismissed       BOOLEAN NOT NULL DEFAULT FALSE, -- removed from « Reprendre » (until watched again)
  watched_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per (user, media, episode); films have episode_id NULL (works on every PostgreSQL version)
CREATE UNIQUE INDEX IF NOT EXISTS watch_history_uniq_episode ON watch_history (user_id, media_item_id, episode_id)
  WHERE episode_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS watch_history_uniq_film ON watch_history (user_id, media_item_id)
  WHERE episode_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_watch_user      ON watch_history(user_id);
CREATE INDEX IF NOT EXISTS idx_watch_media     ON watch_history(media_item_id);
CREATE INDEX IF NOT EXISTS idx_watch_updated   ON watch_history(updated_at DESC);

-- ─── READ HISTORY (manga) ────────────────────────────
CREATE TABLE IF NOT EXISTS read_history (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_item_id   UUID NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  chapter_id      UUID NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  current_page    INTEGER NOT NULL DEFAULT 0,
  completed       BOOLEAN NOT NULL DEFAULT FALSE,
  read_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, chapter_id)
);

-- ─── FAVORITES ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS favorites (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_item_id   UUID NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, media_item_id)
);

CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites(user_id);

-- ─── USER RATINGS ────────────────────────────────────
CREATE TABLE IF NOT EXISTS user_ratings (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_item_id   UUID NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  rating          INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 10),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, media_item_id)
);

-- ─── WHAT WAS SEEN OF TITLES THAT ARE GONE ───────────
-- Progress, « vu », « lu », « Ma liste » and ratings of a title, an episode or a chapter that leaves the
-- library: kept aside by the triggers below, whatever deletes the row, and given back to each account when
-- the title is there again, from any site, under any file name (services/seenMemory.ts)
CREATE TABLE IF NOT EXISTS seen_memory (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          VARCHAR(8) NOT NULL CHECK (kind IN ('watch', 'read', 'list', 'rating')),
  -- The title as it was: what finds it again (title_id: its row, still there when only episodes went)
  title_id      UUID NOT NULL,
  type          VARCHAR(20) NOT NULL,
  name          TEXT NOT NULL,           -- nexus_fold(title)
  year          INTEGER,
  channel       VARCHAR(300),
  tmdb_id       INTEGER,
  tmdb_kind     VARCHAR(5) NOT NULL,     -- 'movie' | 'tv'
  anilist_id    INTEGER,
  mangadex_id   VARCHAR(100),
  -- Its episode or chapter (NULL: the title itself)
  season        INTEGER,
  number        DECIMAL(6,1),
  language      VARCHAR(40),             -- chapter: its version
  -- What the account had: seconds watched, page reached or rating
  value         INTEGER,
  duration      INTEGER,
  completed     BOOLEAN NOT NULL DEFAULT FALSE,
  dismissed     BOOLEAN NOT NULL DEFAULT FALSE,
  first_at      TIMESTAMPTZ NOT NULL,
  last_at       TIMESTAMPTZ NOT NULL,
  remembered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_seen_memory_title ON seen_memory(title_id, remembered_at DESC);
CREATE INDEX IF NOT EXISTS idx_seen_memory_user  ON seen_memory(user_id);
-- (an episode or a chapter that goes looks for its rows)
CREATE INDEX IF NOT EXISTS idx_watch_episode ON watch_history(episode_id) WHERE episode_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_read_chapter  ON read_history(chapter_id);

CREATE OR REPLACE FUNCTION remember_seen() RETURNS TRIGGER LANGUAGE plpgsql AS $remember$
DECLARE
  title media_items%ROWTYPE;
  whole BOOLEAN := TG_TABLE_NAME = 'media_items';
BEGIN
  IF whole THEN
    title := OLD;
  ELSE
    SELECT * INTO title FROM media_items WHERE id = OLD.media_item_id;
    -- Its title is going too: already kept, with all its episodes and chapters
    IF NOT FOUND THEN RETURN OLD; END IF;
  END IF;
  INSERT INTO seen_memory (user_id, kind, title_id, type, name, year, channel, tmdb_id, tmdb_kind, anilist_id, mangadex_id,
                           season, number, language, value, duration, completed, dismissed, first_at, last_at)
  SELECT s.user_id, s.kind, title.id, title.type, nexus_fold(title.title), title.year, title.channel, title.tmdb_id,
         COALESCE(title.tmdb_kind, CASE title.type WHEN 'film' THEN 'movie' ELSE 'tv' END), title.anilist_id, title.mangadex_id,
         s.season, s.number, s.language, s.value, s.duration, s.completed, s.dismissed, s.first_at, s.last_at
    FROM (
      SELECT w.user_id, 'watch' AS kind, e.season, e.episode_number::DECIMAL AS number, NULL::VARCHAR AS language,
             w.progress AS value, w.duration, w.completed, w.dismissed, w.watched_at AS first_at, w.updated_at AS last_at
        FROM watch_history w LEFT JOIN episodes e ON e.id = w.episode_id
       WHERE w.media_item_id = title.id AND (whole OR w.episode_id = OLD.id)
      UNION ALL
      SELECT r.user_id, 'read', NULL, c.chapter_number, c.language, r.current_page, NULL, r.completed, FALSE, r.read_at, r.updated_at
        FROM read_history r JOIN chapters c ON c.id = r.chapter_id
       WHERE r.media_item_id = title.id AND (whole OR r.chapter_id = OLD.id)
      UNION ALL
      SELECT f.user_id, 'list', NULL, NULL, NULL, NULL, NULL, FALSE, FALSE, f.created_at, f.created_at
        FROM favorites f WHERE whole AND f.media_item_id = title.id
      UNION ALL
      SELECT u.user_id, 'rating', NULL, NULL, NULL, u.rating, NULL, FALSE, FALSE, u.created_at, u.updated_at
        FROM user_ratings u WHERE whole AND u.media_item_id = title.id
    ) s;
  RETURN OLD;
END $remember$;

DROP TRIGGER IF EXISTS trg_media_remember ON media_items;
CREATE TRIGGER trg_media_remember BEFORE DELETE ON media_items FOR EACH ROW EXECUTE FUNCTION remember_seen();
DROP TRIGGER IF EXISTS trg_episodes_remember ON episodes;
CREATE TRIGGER trg_episodes_remember BEFORE DELETE ON episodes FOR EACH ROW EXECUTE FUNCTION remember_seen();
DROP TRIGGER IF EXISTS trg_chapters_remember ON chapters;
CREATE TRIGGER trg_chapters_remember BEFORE DELETE ON chapters FOR EACH ROW EXECUTE FUNCTION remember_seen();

-- ─── SYSTEM LOGS ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS system_logs (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  level       VARCHAR(10) NOT NULL CHECK (level IN ('info', 'warn', 'error')),
  message     TEXT NOT NULL,
  context     JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_logs_level   ON system_logs(level);
CREATE INDEX IF NOT EXISTS idx_logs_created ON system_logs(created_at DESC);

-- ─── AUTO UPDATE updated_at ──────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$ BEGIN
  CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();
EXCEPTION WHEN duplicate_object OR insufficient_privilege THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TRIGGER trg_media_updated_at
    BEFORE UPDATE ON media_items
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();
EXCEPTION WHEN duplicate_object OR insufficient_privilege THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TRIGGER trg_watch_updated_at
    BEFORE UPDATE ON watch_history
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();
EXCEPTION WHEN duplicate_object OR insufficient_privilege THEN NULL;
END $$;

-- ─── DOWNLOADS (migration 003) ──────────────────────
CREATE TABLE IF NOT EXISTS downloads (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  kind           VARCHAR(10) NOT NULL CHECK (kind IN ('anime', 'manga', 'film', 'serie', 'youtube')),
  source_script  VARCHAR(10) NOT NULL CHECK (source_script IN ('anisama', 'comics', 'films', 'movix', 'oxtorrent', 'scanmanga', 'torrent911', 'youtube')),
  source_id      TEXT NOT NULL,
  title          TEXT NOT NULL,
  poster_url     TEXT,
  options        JSONB NOT NULL DEFAULT '{}',   -- {"lang": "VOSTFR", "season": "saison1"}
  selection      JSONB NOT NULL DEFAULT '{}',   -- {"episodes": [1, 2]} | {"chapters": [..]} | {}
  status         VARCHAR(10) NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'running', 'paused', 'done', 'failed', 'cancelled')),
  progress       JSONB NOT NULL DEFAULT '{}',
  dest_path      TEXT,
  error          TEXT,
  created_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at     TIMESTAMPTZ,
  finished_at    TIMESTAMPTZ,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_downloads_status ON downloads(status, created_at);
CREATE INDEX IF NOT EXISTS idx_downloads_source ON downloads(source_id);

-- ─── PUSH NOTIFICATIONS & FOLLOWS (migration 004) ──
-- 2. Web Push subscriptions (one per device that allowed notifications)
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  user_agent  VARCHAR(300),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- the device's session: its notifications end with it (sign-out, « Déconnecter », new password)
  session_id  UUID REFERENCES refresh_tokens(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

-- 3. Titles followed for new episodes / chapters (off unless switched on)
CREATE TABLE IF NOT EXISTS follows (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  source_id        TEXT NOT NULL UNIQUE,
  source_script    VARCHAR(10) NOT NULL CHECK (source_script IN ('anisama', 'comics', 'movix')),
  kind             VARCHAR(10) NOT NULL CHECK (kind IN ('anime', 'manga', 'serie')),
  title            TEXT NOT NULL,
  poster_url       TEXT,
  options          JSONB NOT NULL DEFAULT '{}',   -- {"lang": "VOSTFR", "season": "saison1"}
  known            JSONB NOT NULL DEFAULT '[]',   -- episode / chapter numbers already seen
  enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  last_checked_at  TIMESTAMPTZ,
  last_error       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- « Me prévenir »: the accounts told when a followed title's new episodes / chapters are downloaded
-- (the follow is the same for everyone; whoever switched it on is always told, the others choose)
CREATE TABLE IF NOT EXISTS follow_alerts (
  follow_id  UUID NOT NULL REFERENCES follows(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (follow_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_follow_alerts_user ON follow_alerts(user_id);

-- ─── IPTV ─────────────────────────────────────────────
-- IPTV (iptv-org catalogue + the Free-TV playlist): channels, per-user favourites / history,
-- guide, settings. Channel ids are iptv-org ids (« TF1.fr »), « stream-<hash> » for iptv-org
-- streams without channel, « freetv-<hash> » for Free-TV channels iptv-org does not know.
-- « TF1.fr@CA »: the version of a channel another country has.
-- curated = place in the Free-TV playlist (NULL: not in it); best_stream = index of the first
-- stream the last check found working; status comes from iptv_stream_checks.
CREATE TABLE IF NOT EXISTS iptv_channels (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  alt_names   TEXT[] NOT NULL DEFAULT '{}',
  country     TEXT,
  categories  TEXT[] NOT NULL DEFAULT '{}',
  languages   TEXT[] NOT NULL DEFAULT '{}',
  logo        TEXT,
  website     TEXT,
  network     TEXT,
  streams     JSONB NOT NULL DEFAULT '[]',
  labels      TEXT[] NOT NULL DEFAULT '{}',
  status      TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown', 'online', 'offline')),
  status_reason TEXT,
  checked_at  TIMESTAMPTZ,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  curated     INTEGER,
  best_stream SMALLINT,
  -- « Mes chaînes » (iptv_my_channels): its place among them; NULL for the sources' channels
  mine_rank   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_iptv_channels_country    ON iptv_channels(country);
CREATE INDEX IF NOT EXISTS idx_iptv_channels_curated    ON iptv_channels(curated) WHERE curated IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_iptv_channels_categories ON iptv_channels USING GIN (categories);
CREATE INDEX IF NOT EXISTS idx_iptv_channels_languages  ON iptv_channels USING GIN (languages);
CREATE INDEX IF NOT EXISTS idx_iptv_channels_name       ON iptv_channels (lower(name));
CREATE INDEX IF NOT EXISTS idx_iptv_channels_name_fold  ON iptv_channels USING gin ((replace(nexus_fold(name), ' ', '')) gin_trgm_ops);

-- What each stream answered when it was last asked (the pictures themselves, not the playlist only).
-- stream_key = md5 of its address (the address may hold a subscription's name and password).
CREATE TABLE IF NOT EXISTS iptv_stream_checks (
  stream_key  TEXT PRIMARY KEY,
  status      TEXT NOT NULL CHECK (status IN ('unknown', 'online', 'offline')),
  reason      TEXT,
  checked_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_iptv_stream_checks_age ON iptv_stream_checks(checked_at);

-- « Mes chaînes » (IPTV › Paramètres, admins): channels added with their stream address (m3u8),
-- one by one or from an M3U list; written into iptv_channels as « my-<id> » and kept by every
-- refresh. The address may hold the account's credentials: never sent to a browser.
CREATE TABLE IF NOT EXISTS iptv_my_channels (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name        TEXT NOT NULL,
  url         TEXT NOT NULL,
  country     TEXT,
  logo        TEXT,
  position    INTEGER NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_iptv_my_channels_url ON iptv_my_channels(url);

-- No foreign key to iptv_channels: a channel can leave the catalogue for a while (stream
-- down) and come back; the user's favourites and history are kept meanwhile.
CREATE TABLE IF NOT EXISTS iptv_favorites (
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id  TEXT NOT NULL,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, channel_id)
);

CREATE TABLE IF NOT EXISTS iptv_history (
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id  TEXT NOT NULL,
  watched_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  plays       INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, channel_id)
);
CREATE INDEX IF NOT EXISTS idx_iptv_history_recent ON iptv_history(user_id, watched_at DESC);

CREATE TABLE IF NOT EXISTS iptv_epg (
  channel_id  TEXT NOT NULL,
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL,
  title       TEXT NOT NULL,
  description TEXT,
  PRIMARY KEY (channel_id, starts_at)
);

-- Facets (countries, categories, languages with their counts), last refresh, settings
CREATE TABLE IF NOT EXISTS iptv_meta (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── TRANSFERS ─────────────────────────────────────────
-- Transferts (Aperçu, admins): files sent from one device, shown at once on the account's other
-- devices; the file itself sits in TRANSFERS_DIR under its id, kept a few days.
CREATE TABLE IF NOT EXISTS transfers (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  size        BIGINT NOT NULL,
  mime        TEXT,
  device      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_transfers_user ON transfers(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_expires ON transfers(expires_at);

-- ─── RENAMES (Jellyfin names) & APP SETTINGS ──────────
-- Renaming the library to Jellyfin's names (services/renamer.ts): every file / folder moved, by
-- batch (« Annuler » puts a batch back), and the settings of the app (« auto » renaming).
CREATE TABLE IF NOT EXISTS media_renames (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  batch_id      UUID NOT NULL,
  media_item_id UUID,
  title         TEXT,
  from_path     TEXT NOT NULL,
  to_path       TEXT NOT NULL,
  seq           INTEGER NOT NULL,
  auto          BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  undone_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_media_renames_batch ON media_renames(batch_id, seq);
CREATE INDEX IF NOT EXISTS idx_media_renames_created ON media_renames(created_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── SCHEMA MIGRATIONS (see db/migrations/README.md) ─
CREATE TABLE IF NOT EXISTS schema_migrations (
  version     VARCHAR(255) PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
