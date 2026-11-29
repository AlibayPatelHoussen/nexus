-- Mangas: better MangaDex matching.
-- « Boruto » (anime-sama's name for Boruto: Naruto Next Generations) was matched to « Kawaki's Childhood
-- (Fan colored) », a fan-coloured one-shot whose alternative title is « Boruto ». Derived works (fan colored,
-- doujinshi, one-shot, anthology) now come last unless the folder names them, the folder's chapters must fit
-- a finished work, and near ties go to MangaDex's relevance order.
--
-- origin NULL = looked up again by the next scan (opening the Manga page is enough), once: a new match
-- replaces the title, cover and synopsis (the chapters, reading progress and favourites stay).
UPDATE media_items SET origin = NULL WHERE type IN ('manga', 'webtoon');
