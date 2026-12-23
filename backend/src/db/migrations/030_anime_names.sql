-- Animes whose folder was read wrong: what follows the last dot of a name was taken for a file's extension
-- (« Dr. Stone » was looked up as « Dr », « D.Gray-man » as « D »), and a first word followed by a dash was
-- dropped (« One-Punch Man » → « Punch Man », « K-On! » → « On! »). Those whose title does not start like
-- their folder's name (its first one, if Nexus has renamed it since) are matched again by the next scan,
-- once (meta_checked_at NULL, as in 016); the others stay. Films and series put themselves right the same
-- way (services/scanner.ts), mangas at each full scan.
CREATE TEMP TABLE misread ON COMMIT DROP AS
SELECT id FROM (
  SELECT id, title, name, replace(nexus_fold(regexp_replace(name, '\[[^]]*\]|\([^)]*\)', ' ', 'g')), ' ', '') AS folder
    FROM (
      SELECT m.id, replace(nexus_fold(m.title), ' ', '') AS title,
             regexp_replace(COALESCE((
               SELECT r.from_path FROM media_renames r
                WHERE r.media_item_id = m.id AND r.undone_at IS NULL
                  AND regexp_replace(r.from_path, '/[^/]*$', '') = regexp_replace(m.file_path, '/[^/]*$', '')
                ORDER BY r.created_at, r.seq LIMIT 1), m.file_path), '^.*/', '') AS name
        FROM media_items m WHERE m.type = 'anime'
    ) named
) a
WHERE name ~ '\.|^[A-Za-z0-9]+\s*-' AND strpos(folder, title) <> 1 AND strpos(title, folder) <> 1;

UPDATE media_items
   SET tmdb_id = NULL, tmdb_kind = NULL, overview = NULL, imdb_id = NULL, imdb_rating = NULL, imdb_votes = NULL,
       imdb_checked_at = NULL, key_art_path = NULL, logo_path = NULL, hero_backdrop_path = NULL,
       artwork_checked_at = NULL, meta_checked_at = NULL
 WHERE id IN (SELECT id FROM misread);
UPDATE episodes SET title = NULL, overview = NULL, thumbnail_path = NULL, air_date = NULL
 WHERE media_item_id IN (SELECT id FROM misread);
