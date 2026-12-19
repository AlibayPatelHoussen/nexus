-- Comics from comics-tracker.net (downloaders/comicstracker.py): in the download queue, and followed
ALTER TABLE downloads DROP CONSTRAINT IF EXISTS downloads_source_script_check;
ALTER TABLE downloads ADD CONSTRAINT downloads_source_script_check
  CHECK (source_script IN ('anisama', 'comics', 'films', 'movix', 'oxtorrent', 'torrent911', 'youtube'));
ALTER TABLE follows DROP CONSTRAINT IF EXISTS follows_source_script_check;
ALTER TABLE follows ADD CONSTRAINT follows_source_script_check
  CHECK (source_script IN ('anisama', 'comics', 'movix'));
-- Comics: their synopsis from Google Books (by their albums' ISBNs), their genres from the Grand Comics
-- Database, each looked up once (no key for either)
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS books_checked_at TIMESTAMPTZ;
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS gcd_checked_at TIMESTAMPTZ;
