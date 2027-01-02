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
