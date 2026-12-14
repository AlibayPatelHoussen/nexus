-- Films: several files of the same film (same TMDB id: the VF from one site, the VOSTFR from another,
-- a 4K and a 1080p…) are one title in Nexus, with « Version » to choose. The other files point to the
-- title shown; NULL: the title itself. Grouped by services/filmVersions.ts after each film scan
-- (and when Nexus starts).
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS version_of UUID REFERENCES media_items(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_media_version_of ON media_items(version_of) WHERE version_of IS NOT NULL;
