# Download scripts (Nexus copies)

Copies of the scripts of `/media/scripts/` (which stay untouched, as a backup),
with a non-interactive mode used by Nexus. Without `--json` they behave like the
originals (menus, questions).

```
python3 anisama.py --json --search "one piece"
python3 anisama.py --json --details anisama:anime:one-piece
python3 anisama.py --json --latest            # the home page's latest additions (scans, episodes)
python3 anisama.py --json --download anisama:anime:one-piece --season saison1 --lang VOSTFR --episodes 1-12 --dest /media/animes
python3 anisama.py --json --download anisama:manga:one-piece --lang VF --chapters 1-50 --dest /media/scans
python3 comicstracker.py --json --search "absolute batman"
python3 comicstracker.py --json --details comics:manga:bone_1995~t
python3 comicstracker.py --json --latest      # the scantrad series' last issue online
python3 comicstracker.py --json --download comics:manga:absolute_batman_2026~s --lang VF --chapters 7-25 --dest /media/scans
xvfb-run -a --server-args="-screen 0 1920x1080x24" python3 scanmanga.py --json --search "beware"
xvfb-run -a --server-args="-screen 0 1920x1080x24" python3 scanmanga.py --json --download 'scanmanga:manga:11446~Warning-Beware-of-the-Dog' --chapters 1-3 --dest /media/scans
python3 movix.py   --json --download movix:tv:37854 --lang VF --season 1 --episodes 1-12 --dest /media/series
python3 movix.py   --json --download movix:movie:603 --lang VF --dest /media/films
python3 movix.py   --json --download movix:movie:693134 --lang VF --quality max --dest /media/films      # 4K / 1440p when there is
python3 movix.py   --json --download movix:tv:1418 --lang VF --season 7 --episodes 5 --dest /media/series --replace '{"5": "/media/series/…/S07E05.mp4"}'
python3 films.py   --json --download films:<id> --dest /media/films --title "Avatar"
python3 youtube.py --json --download youtube:<videoId> --dest /media/youtube
```

Output: one JSON object per line — `result`, `details`, `item_start`, `progress`,
`item_done`, `item_skipped`, `error`, `done`. Human messages go to stderr. A `progress` with a `note`
(« Recherche de sources… ») says what is waited for: the queue shows it in place of the figures. movix's `item_done` has the
picture written (`quality`: « 1080p », null when it is not known) and its `item_skipped` the `reason`: `exists`, or `best` (the
file to replace was kept, there is nothing better).

- No key in these files: `TMDB_API_KEY` comes from the environment (Nexus passes
  it), else from `backend/.env`.
- `anisama.py` keeps its catalogue in `data/catalogue.json` (not versioned),
  copied from `/media/scripts/catalogue.json` the first time; posters and
  synopses found during searches are added to it.
- Files being downloaded are named `.part-…` and renamed when complete.
- `movix.py --lang VOSTFR` downloads the VOSTFR or nothing: the players listed under that language, the sources whose name or
  sound says it. A source that does not say its language is taken for VF only, never one of the other language;
  « Aucune source en VOSTFR n'a fonctionné » otherwise.
- movix moves from one domain to another (`movix.college` → `movix.ninja`, December 2026). The address that works and its
  API's are kept in `data/movix_site.json` (not versioned; Réglages › Bibliothèque › movix writes it too, tried first) and
  used for every page and call of a run (`use_site()`): when the site stops answering, `site_url()` follows a redirect to
  its new domain, else the address movix's official page gives (movix.online, the « Nos URLs » link of the site, read in
  its script) — never a domain that page lists as a clone or as blocked, never a local address. The API's address is read
  in the site's own script (`api_of`: `api.<its domain>`, never TMDB's). A run whose API calls all failed (refused,
  unreachable, 5xx — not a 404) marks it down (`why: api`, `note_api`) until one answers. `DEFAULT_SITE_URL` /
  `DEFAULT_API_URL` are the last addresses known when the script was written. `--json --site` only looks for the site
  and calls its API once (Nexus runs it every 6 hours and tells the admins when it is down, moved or must be pasted).
- `movix.py` calls movix's API (`api.movix.ninja`) from a movix page (`MOVIX_SITE`; `PageApi`, headless Chromium, started at
  the first call, one per script): Cloudflare answers scripts with a 403 page since December 2026, the site's own page gets
  its answers. Languages of a film: fstream (VFF / VFQ / VOSTFR), wiflix, swiftflow and cpasmal (`vf` / `vostfr`).
- Three languages: VF, VOSTFR, and VOSTA (the original sound with English subtitles; folder `VOSTA/`), shown when a title has no
  VOSTFR. Where a title is looked for (`title_players`: every source asked at the same time; for an episode too): the streams
  whose sound can be chosen (Vodix, movix's own source, and purstream's « MULTI » playlists); the players that say the language;
  for VF, those that do not say theirs; for VOSTFR / VOSTA, the VO players of movix's
  page (`take_vo`, « Lecteurs VO/VOSTFR »: Vidy in 1080p, Vidlink, Videasy — never those that first check for a person). A player three
  titles in a row got nothing from is left out for the run; what is far shorter than TMDB's length is an advert.
- The picture (`Title`, January 2027; the first source that answered was taken before, 360p nine times out of ten): every source
  is read before anything is taken — its playlists (`master_tracks`), else one piece (`nexus_cli.probe_picture`) —, and the best
  one is downloaded (`Title.order`: surely the title, the language said, then the picture), the next one when it stops on the way.
  `--quality 1080p` (by default) wants 1080p, else 1440p, 720p, 4K, 480p (`WANTED`); `max` the finest (`WANTED_TOP`). A picture is
  worth the lines it shows (`shown`: 1920 × 804 is 1080p; fewer when it weighs too little for its size). From what is read at
  once to what is not (`download_title`): purstream; Vodix, when its labels say it has better (`vodix_labels`); the players'
  pages, several at a time, the likeliest first (`HOSTS`: vidzy, voe…, uqload last), until one has the picture asked, 90 s once a
  decent one is there. The next episodes are content with what the last one got from the same place (`_GAVE`).
  The details say what is above 1080p (`finer`: `more`, per language and season), from the names of purstream's and Vodix's pictures.
- vidzy signs the address of its first playlist only, and its own player puts that signature on all the rest: without it each
  piece is refused (`nexus_cli.signed_like`).
- purstream's host answers 403 to whatever says which page it comes from (a `Referer`, an `Origin`, movix's own too; January 2027) and
  200 to what does not: a host that refuses is asked once more without them, and everything of that stream is then read so (`_read`, `PLAIN`).
- `--replace` (movix): a file there, of any name, gives its place to a finer picture (`finer_picture`: a higher grade; both sounds
  when it has both). It stays until the new one is complete (`.part-…`, then renamed over it: same path, same title in Nexus; only
  an `.avi` and the like become an `.mp4`). Only files of `--dest`. Nexus chooses them (`services/downloadFiles.ts`): those in the language asked.
  Vidy's page asks a title's facts to a copy of TMDB that answers 504 for minutes at a time, and then plays nothing: TMDB itself
  answers in its place (`TMDB_COPY`, `_tmdb_answer`; the key stays here). It asks its servers one after the other and waits
  for ever for one that says nothing: after 3 s of silence the next one is picked in its menu, Phoenix first, only among those with the
  original sound (`NEXT_SERVER`: Stree 2, PK, Mirzapur and the end of Panchayat's season 4 were there). The same when a server plays
  another film of that name (« Leo »: 107 minutes for 164): what a player gives must last what TMDB says (`_right_length`), and the
  subtitles must end with the video (`_same_title`).
- The sound of a VO is the film's original language (TMDB `original_language`, never a French one or a dub: `_vo_audio`; another
  language of India's for an Indian film, whose « original » differs from one source to the other: `INDIAN`), read by ffmpeg with that
  track only (`ffmpeg_download(…, more_inputs, output_args)`). Vodix's streams come from the watch page (`/watch/movie/<id>`,
  `/watch/tv/<id>/s/<s>/e/<e>`; `vodix_streams`: the `/e/<code>/source` answer, an `index.m3u8`), for this machine's address only.
- The subtitles go next to the video as `<video>.fr.default.srt` (`.en.default.srt` for VOSTA), WebVTT → SubRip. Taken, in this order
  (`_find_subtitles`): those listed in the stream's own playlist (purstream), Vodix's text ones (`subtitles.json`, `format: text`,
  neither the « bitmap » pictures nor the forced ones), subs.wing.st's made for the same cut (`_same_cut`: their last line ends
  before the video does, the closest), else those of Vidlink's player (`vidlink_captions`: one page of it answers for a whole
  series; some French ones are automatic translations and say so in their first line). Without subtitles nothing is downloaded:
  « Pas de sous-titres français pour ce titre : prends-le en VOSTA (sous-titres anglais) ».
  A film's VO from Vodix or purstream keeps the French sound too (VO first and default, then the VF; subtitles `<video>.fr.srt`).
- A title's page says the languages it has (`film_langs`, `_ep_langs`): the sources', the VO with the subtitles there are.
- A player that is gone (error page, « File Not Found », host unreachable) is left at once (`_player_gone`), one refused (403, 503)
  after its own check had 10 s to let the browser in; it is never clicked meanwhile.
- One file per film: before a film download, `film_files` finds the film's files there (`FILMS_DIR/VF|VOSTFR|VOSTA/<slug>_<year>.mp4`,
  `* [tmdbid-N]` folders, `.X.nexus.json` hints with its TMDB id) and `film_versions` reads what each holds (ffprobe's audio
  languages, else the hint's `lang` / the folder or name, French by default; French subtitles beside or inside it). The
  language there: skipped. The other one there: `add_language` takes both sounds from Vodix (`master_tracks`) — the file is
  Vodix's video (same size, codec, length ± 2 s: `_same_video`) → only the missing audio is downloaded and remuxed with the
  file (`-c copy`, the asked language first and default, languages tagged); another video → the film again from Vodix with
  both sounds, in its place (same path: an `.mkv` is written as Matroska, `fmt`). The VO already there without subtitles → only subtitles. Vodix without both
  sounds → the film apart, as before.
- `oxtorrent.py`: the site's address comes from its portal; when the portal's address refuses the server or is not
  OxTorrent (its name nowhere on the home page: the portal showed Torrent911, another site, in December 2026), the addresses of
  `SITES` are tried (`www.oxtorrent.co`), and the one that answers with OxTorrent's pages is kept a day (`data/oxtorrent.json`,
  with `"oxtorrent": true` — an address kept without it is checked again —, or forced with `OXTORRENT_URL`). Two kinds of pages are read: `/detail/<n>` (the portal's site) and `/torrent/<n>/<name>` (oxtorrent.co:
  result rows without classes, the category from the icon, numbered result pages `/page/<n>`, magnet only; its ids keep the name, `oxtorrent:film:<n>-<name>`,
  since `/torrent/<n>` alone is a 404). When no address gives the page (Cloudflare's human check on oxtorrent8.cc since
  December 2026, a site down…), the search says why (« OxTorrent inaccessible : … », shown under the search in Nexus)
  instead of « no result ». Nexus does not try to pass that check: it is the site's own protection. A results page with
  torrent links but no results table (a layout the script does not read) is told too: « … sa page de résultats a changé ».
- `torrent911.py`: Torrent911 (www.torrent911.app), a site of OxTorrent's family, run by `oxtorrent.py`'s engine with its own
  profile (`use_site`: ids `torrent911:<kind>:<n>-<name>`, « Torrent911 inaccessible : … », `data/torrent911.json`, forced with
  `TORRENT911_URL`, a redirect to a new domain followed). Its search shows cards (`.banner-byx`: the work's title, « FILMS » /
  « SERIES ») without size nor seeds, pages `/recherche/<q>/2`…: the pages of the cards that match the search are read, 8 at a
  time, `DETAIL_LIMIT` (120) at most (size, seeds, category, and the exact release name — `.maximum`, or the `<strong>` before a
  film's story —, which gives the quality / language / episode where the card's title is the site's own wording). A card whose
  page cannot be read is left out. Its torrent pages are oxtorrent.co's (magnet only); a relative picture becomes a full address.
- Torrents, the search: letters and digits only (Torrent911 answers 404 to an apostrophe or a slash), « S.W.A.T. » asked as
  « SWAT »; Torrent911 gives what has one of the words, the newest first, so when nothing on its pages has them all the longest
  word is asked alone. Words the sites' own search ignores (« The Last of Us », « You ») find nothing.
- Torrents, the download (`aria2()`, `trackers.py`): a magnet only (no `.torrent` on these sites since December 2026), so even the
  list of files comes from the people who share it. aria2 alone asks one tracker (the first that answers, 15 s lost for each
  silent one), says « nothing left to receive » as long as it only has the magnet (some trackers then name nobody who has the
  files) and enters no DHT. `trackers.Swarm` is a tracker of its own on 127.0.0.1 (secret path), the only one given to aria2: it
  asks the magnet's trackers and the public ones of the day (ngosang/trackerslist, `data/trackers.json`, a day; `KNOWN` else) all
  at once, over UDP and HTTP(S) (a network that lets no UDP out still finds people), and hands over everybody they name —
  public addresses only, trackers and people alike. A DHT node that answers is given to aria2 too.
  The queue says « Recherche de sources… », « N sources trouvées, connexion… », then the figures, « Plus personne n'envoie pour
  l'instant… » after 20 s without a byte. Nobody comes: it ends with the reason (`nobody_comes`) — no tracker answers after 1 min
  (the server's network), nobody shares it after 5 min, none of the people found answers after 10 min; 30 min without a byte
  later on. What was received is kept in `.part-<site>-<n>` (the list of files too, `<hash>.torrent`) and goes on from there.
  `NEXUS_ALLOW_PRIVATE=1` (tests): the magnet's own trackers only, on this machine.
- Torrents (both sites): each search card gives the TMDB id it was matched to (`tmdb_id`), by which Nexus finds a library title
  among the cards (« Télécharger » on its page). A series' or an anime's episodes join the folder already there for it
  (`nexus_cli.series_folder`: movix's « Titre_avec_underscores », anime-sama's, a torrent's), in the `--dest` given — the
  library folder that holds the title when the download starts from its page.
- A stop (SIGTERM from Nexus: pause, cancel, restart) kills the script's whole process group: ffmpeg ends on
  SIGTERM only at its next packet, never if the host went silent. ffmpeg / ffprobe read with `-rw_timeout`
  (`FFMPEG_RW_TIMEOUT_S`, 60 s); a stream cut short that way (under 95 % of its length) is a failure.
- `anisama.py`: a player that writes its stream in its page (ansembed.net, sendvid) is read without a browser
  (`_stream_in_page`), the others are opened in one.
- `youtube.py`: a link whose page YouTube refuses to the server (« prove you are not a robot ») is found by its id in YouTube's
  search, which still answers; a search that fails says why (`nexus_cli.ytdlp_reason`).
- `anisama.py` keeps, next to a manga's chapters, the names anime-sama gives the work (`.nexus.json`,
  `anime_sama.names`, from the title page's `#titreOeuvre` / `#titreAlter`): Nexus finds the right MangaDex entry with them.
  A manga's chapters join its folder (`nexus_cli.manga_folder`): the library title's (`--folder`, found by Nexus), else the one
  anime-sama's downloads of this work went to (its `.nexus.json`), else the one of that name (accents, case and punctuation
  aside; never a comic's), else a new one. A chapter already there in any form the library reads (`.pdf`, `.cbz`, `.zip`, a
  folder of pages) is skipped.
- `comicstracker.py`: comics from comics-tracker.net, read through the site's own JSON (no account): `/api/search` (French
  editions), `/api/editions/by-series`, `/api/editions/<id>/data`, the `/scantrad` page (`__NEXT_DATA__`: the series translated
  issue by issue, and which issues are online). One Nexus title per series' albums (`comics:manga:<series>~t`, « Tome N »; `~v` when
  the publisher counts them in « Vol. N » beside the tomes), its numbered issues (`~n`, « Numéro N »: kiosk magazines), a scantrad series
  (`~s`, « Titre (Scantrad) ») or a one-shot (`comics:manga:<edition>`); the year is in the title (« Absolute Batman (2025) ») so
  that two series of one name stay apart. The site opens a series anew every year (« Batman » 2012, 2013…): those that go on with
  one numbering are one title (`runs`), found by the id of any of its years. The whole answer of a search is read, page by page.
  An album's pages: `/api/r2-proxy/list?prefix64=` (signed for about a day, header `x-pages-query`), then each image from
  images.comics-tracker.net, else (that host unreachable) through the site (`/api/r2-proxy/image`). Saved as
  `<Titre>/VF/Tome N.cbz` (images only, in order, `0001.jpg`…). Next to it, `.nexus.json` « comics » says which title it is
  (id, title, cover, year, the original US series its albums collect — from their contents « Absolute Batman (2024) #1 » —
  and the French albums' ISBNs): the library shows the folder as that comic (« Comics » pill, never looked up on MangaDex),
  takes its synopsis from Google Books (by ISBN) and its genres from the Grand Comics Database (the French album by its
  barcode / ISBN, else the original series' first issue), and « Télécharger » / the automatic downloads find it again by its id. A folder renamed by hand is
  found again by its `.nexus.json`. `--latest`: one card per scantrad series with an issue online (Nexus checks the followed
  ones at once, every 10 minutes). `COMICSTRACKER_URL` forces the site's address.
- `scanmanga.py`: mangas / manhwas / webtoons from www.scan-manga.com (`pip install nodriver curl_cffi beautifulsoup4`, Google
  Chrome or Chromium — else Playwright's —, Xvfb; `deploy.sh` installs the packages and Xvfb). Without a screen (Nexus) it starts Xvfb
  itself, only while Chrome runs (`screen`). Chrome is started by the script, not by nodriver (`start_chrome`: 25 s, its own words when it
  stops, `--no-sandbox` only when the system refuses the sandbox); Ubuntu's snap is never used. Chrome (nodriver, never headless, one at a time: `data/scanmanga.lock`)
  opens the site as what it is — shown as a phone, Cloudflare refused the owner's tick —, its cookies, User-Agent and client hints are kept in
  `data/scanmanga_session.json` (0600) and used by curl_cffi for pages and pictures, all the same
  and `Referer: https://www.scan-manga.com/`. A 403 / 503 opens Chrome again on the refused page, 3 times a run at most.
  Search: `bqj.scan-manga.com/search/quick.json` (the site's own box), which gives up to 20 titles for the letters of any one word: only
  those close to what was typed are kept, the closest first (`search_results`, `nexus_cli.closeness`); when none is, its longest word is
  asked alone, then the beginning of that word. A title « pour public averti » is read once its notice is answered (`NOTICE`, the page's own « OK »); what the site
  answers instead of a page is told. Chapters: the title's page (`li.chapitre`), without novels,
  « Extra » ones, those of two decimals (« 4-12 »), nor those with a padlock (links to the publisher). A chapter's pages: lazy addresses in the page
  (`data-src`, `data-original`…), else the site's reader in Chrome, a box
  per page whose picture has no address (`blob:`; `_read_boxes`: its bytes as they are, in order, a page that does not come = a failure), else any
  reader scrolled (`_read_pages`: the pictures of the biggest folder); fewer
  than the reader's page list says = a failure, never a short chapter. Saved as `<Titre>/VF/Chapitre N.cbz`.
  Chapters are behind a check that wants a person (December 2026): the script does not tick it. The error says `check: true`, the page
  is kept in `data/scanmanga_check.json`, and `--json --verify` shows Chrome's window on it (`screen` lines: JPEG in base64, about two a second when it
  changes) and passes on the taps read on stdin (`{"x": 0.5, "y": 0.5}`, from 0 to 1; 5 minutes): Nexus' « Vérifier » (Téléchargements, admins).
  Once passed (`passed` line), the chapters the job still had to get are read in that window (10 minutes; `data/scanmanga_read/`, each used once by its
  download): opened again, Chrome is asked for the box even with the session that passed, which curl_cffi goes on using.
  Or from a computer with a screen: `ssh -X <server>`, `python3 downloaders/scanmanga.py`, a chapter, tick the box (5 minutes, `SCANMANGA_WAIT`), as the account
  that runs Nexus (its profile and session are in `data/`); the
  session is then used by the other runs until Cloudflare ends it. `SCANMANGA_CHROME` names another browser.
- `films.py`: the site moves from one domain to another. The address that works is kept in
  `data/films_site.json` (not versioned; Réglages › Bibliothèque › Site de films writes it too, tried first);
  when it stops answering, `site_url()` follows the site (redirect, « nouvelle adresse » page, the other
  addresses it showed while it worked — never a local address) and remembers the new one.
  The page of an old address naming the new one is followed (« … devient tiktav.com », December 2026), and so is a front page
  that only opens the door (`_entrances`: `tiktav.com` → `/1ca6472/` → `/1ca6472/home/tiktav`); share links are not.
  `DEFAULT_SITE_URL` is the last address known when the script was written. `--json --site` only looks for the
  site (Nexus runs it every 6 hours and tells the admins when it is down, moved or must be pasted).
  Search: « Rien pour « … » » is no result (the films of the day under it are not answers); then its « Vouliez-vous dire… » is
  followed when every word of it was typed (`_meant`: « Avatar » for « avatar 2 », not « Maman » for « jawan »), else the longest word is
  asked alone; the closest titles first (`nexus_cli.closeness`).
  Film cards: the title is read from every link to the film (image `alt`, a `…title` / `…titre` element, the text),
  then from the card around them (its title element or heading), and the year from the card (`<span>2009</span>`):
  the poster link alone gives no title any more (zagziv.com, December 2026). `--title` (Nexus passes the one chosen
  in the search) names the item and the file when the film's page title does not name the film; the site's own name is taken
  out of it (« Tiktav - Avatar (2009) »).
  The stream is the one the player asks for; after 5 s, the one written in the player's page (`_stream_in_frames`: sharecloudy
  writes it in clear, its player's library may be gone). What the host says instead (« Vidéo en cours de transfert ») is told
  in Nexus at once (`_said_in_frames`, `nexus_cli.PLAYER_GONE`, shared with movix's players): the page's largest frame is the
  player, a smaller one an advert whose « Page not found » says nothing of the film.

## IPTV (`iptv_cli.py` + package `iptv/`)

Not a copy of an owner's script: the IPTV module of Nexus, standard library only.
It reads the public lists of [iptv-org](https://github.com/iptv-org/iptv) (the
`api/*.json` files, its lists by country, the `index.m3u` playlist as a fallback) and the hand-picked playlist of
[Free-TV](https://github.com/Free-TV/IPTV), merged into one catalogue. It never invents data.

```
python3 iptv_cli.py refresh --out /tmp/catalogue.jsonl    # fetch + parse + merge → catalogue (one channel per line)
python3 iptv_cli.py check --in /tmp/streams.json --workers 4   # check streams (--by-channel: those of a channel in turn, until one works)
python3 iptv_cli.py resolve --url https://www.youtube.com/@chaine/live   # the live stream of a page (yt-dlp)
python3 iptv_cli.py epg --url https://…/guide.xml.gz --ids TF1.fr,France2.fr --hours 24
```

- `sources.py`: downloads with timeouts, conditional requests (ETag / Last-Modified)
  and a cache in `data/iptv/` (not versioned); mirrors in order, then the cached copy
  when every mirror is down. `IPTV_API_BASE` / `IPTV_PLAYLIST_URL` / `IPTV_LISTS_URL` / `IPTV_FREETV_URL`
  (comma lists; `off` leaves the last two out) and `IPTV_DATA_DIR` override the defaults.
- `sources.read_lists`: the country each stream is for. The API does not say it; the project's own lists do, by
  their names (`streams/fr_pluto.m3u`: Pluto TV France). Read in the project's archive (1 MB), in memory.
- `catalogue.py`: one entry per channel with its streams (deduplicated, http(s) only,
  main feed first), logo, country, categories, languages. A channel broadcast in several
  countries is one channel in each, with its streams there (`OnePiece.us`, `OnePiece.us@FR`).
  Channels on the iptv-org blocklist (DMCA / NSFW), adult and closed channels are left out.
- `freetv.py`: the Free-TV entries join the catalogue — same channel id, else same stream
  address, else the same name in the same country: the stream is added to that channel
  (Free-TV's first: it is hand-picked); otherwise a new channel with what the playlist
  says, nothing more. Its marks are read (Ⓢ not HD, Ⓖ only in its country), its order is
  kept (`curated`: the channels people expect first). Blocklisted channels and DASH
  streams (`.mpd`, unreadable by the player) are left out. iptv-org down: Free-TV alone.
- `resolver.py`: Free-TV lists some channels by the page of their live (YouTube Ⓨ, Twitch Ⓣ,
  Dailymotion Ⓓ). The stream behind the page is looked up with yt-dlp when the channel is
  played or checked (it changes every few hours, it is never stored). Those three sites
  only, HLS only. Without yt-dlp these channels say so; `IPTV_YTDLP` names another command.
- `stream_checker.py`: a stream works when its pictures come: its playlist, then a variant,
  the key and the first 8 KB of a segment (many dead channels still have a playlist, many
  geo-blocked ones only refuse their segments); 401 / 403 / 451 are reported as « géo-bloqué ».
  A web page or a DASH manifest answers but cannot be played: reported down, with the
  reason. A bare MPEG-TS stream works: the Nexus server converts it with ffmpeg when it is watched.
  Three requests at once to the same host at most. Nexus checks favourites and watched channels
  first, a few at a time; a whole list only when an admin asks for it.
- `epg.py`: iptv-org publishes no ready-made guide; with an XMLTV address set in
  Nexus (IPTV › Paramètres), the programmes of the catalogue channels are read
  (streamed, gzip accepted).
- Output: JSON lines (`progress`, `result`, `done` / `error`) like the other scripts.
- Tests: `python3 -m unittest discover downloaders` (local HTTP server, no internet).
