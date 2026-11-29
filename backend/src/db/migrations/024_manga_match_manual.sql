-- Mangas: « Pas le bon titre ? » on a manga's page lets an admin choose the right MangaDex work
-- (the automatic match can still be wrong: « Boruto » gave a fan-coloured one-shot). The choice is
-- kept: the scanner never looks such a manga up again.
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS match_manual BOOLEAN NOT NULL DEFAULT FALSE;
