-- Series / animes: the VF and the VOSTFR of an episode (same season, same number: « VF/Saison_1 » beside
-- « VOSTFR/Saison_1 », « Saison1 — VF » beside « Saison1 — VOSTFR ») are one episode, with « Version »
-- to choose. The other file points to the episode shown; NULL: the episode itself. Grouped by
-- services/episodeVersions.ts at each scan of the show.
ALTER TABLE episodes ADD COLUMN IF NOT EXISTS version_of UUID REFERENCES episodes(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_episodes_version_of ON episodes(version_of) WHERE version_of IS NOT NULL;
