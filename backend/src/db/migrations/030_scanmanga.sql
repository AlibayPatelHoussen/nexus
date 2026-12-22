-- Mangas from scan-manga.com (downloaders/scanmanga.py): in the download queue, and followed
ALTER TABLE downloads DROP CONSTRAINT IF EXISTS downloads_source_script_check;
ALTER TABLE downloads ADD CONSTRAINT downloads_source_script_check
  CHECK (source_script IN ('anisama', 'comics', 'films', 'movix', 'oxtorrent', 'scanmanga', 'torrent911', 'youtube'));
ALTER TABLE follows DROP CONSTRAINT IF EXISTS follows_source_script_check;
ALTER TABLE follows ADD CONSTRAINT follows_source_script_check
  CHECK (source_script IN ('anisama', 'comics', 'movix', 'scanmanga'));
