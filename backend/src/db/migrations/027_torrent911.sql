-- Torrents from Torrent911 (downloaders/torrent911.py) in the download queue
ALTER TABLE downloads DROP CONSTRAINT IF EXISTS downloads_source_script_check;
ALTER TABLE downloads ADD CONSTRAINT downloads_source_script_check
  CHECK (source_script IN ('anisama', 'films', 'movix', 'oxtorrent', 'torrent911', 'youtube'));
