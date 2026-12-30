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
python3 films.py   --json --download films:<id> --dest /media/films --title "Avatar"
python3 youtube.py --json --download youtube:<videoId> --dest /media/youtube
```

Output: one JSON object per line — `result`, `details`, `item_start`, `progress`,
`item_done`, `item_skipped`, `error`, `done`. Human messages go to stderr. A `progress` with a `note`
(« Recherche de sources… ») says what is waited for: the queue shows it in place of the figures.

- No key in these files: `TMDB_API_KEY` comes from the environment (Nexus passes
  it), else from `backend/.env`.
- `anisama.py` keeps its catalogue in `data/catalogue.json` (not versioned),
  copied from `/media/scripts/catalogue.json` the first time; posters and
  synopses found during searches are added to it.
- Files being downloaded are named `.part-…` and renamed when complete.
- `movix.py --lang VOSTFR` downloads the VOSTFR or nothing: the players listed under that language first, then the
  sources whose name says it. A source that does not say its language is taken for VF only (with movix's own player,
  which plays the French dub), never one of the other language; « Aucune source en VOSTFR n'a fonctionné » otherwise.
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
- VOSTFR without a VOSTFR player (most films since December 2026; an episode when its players fail): `vo_with_subtitles`
  opens movix's watch page (`/watch/movie/<id>`, `/watch/tv/<id>/s/<s>/e/<e>`), where movix's own source Vodix (« MULTi »)
  is asked for the stream by the page itself (`vodix_streams`: the `/e/<code>/source` answer, an `index.m3u8`). The video
  is kept with the audio track of the film's original language (TMDB `original_language`, never a French one or a dub:
  `vo_tracks`), read by ffmpeg with that track only (`ffmpeg_download(…, more_inputs, output_args)`), and the French
  subtitles go next to it as `<video>.fr.default.srt`: Vodix's text ones (`subtitles.json`, `format: text`, not the
  « bitmap » pictures nor the forced ones; WebVTT → SubRip), else subs.wing.st's of the same length. No French subtitles:
  nothing is downloaded. Films say VOSTFR available when Vodix has them in « MULTi » (`_vodix_vo`); a film's VOSTFR from
  Vodix keeps the French audio too (`keep_french`: VO first and default, then the VF; subtitles `<video>.fr.srt`).
- One file per film: before a film download, `film_files` finds the film's files there (`FILMS_DIR/VF|VOSTFR/<slug>_<year>.mp4`,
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
- `anisama.py` keeps, next to a manga's chapters, the names anime-sama gives the work (`.nexus.json`,
  `anime_sama.names`, from the title page's `#titreOeuvre` / `#titreAlter`): Nexus finds the right MangaDex entry with them.
  A manga's chapters join its folder (`nexus_cli.manga_folder`): the library title's (`--folder`, found by Nexus), else the one
  anime-sama's downloads of this work went to (its `.nexus.json`), else the one of that name (accents, case and punctuation
  aside; never a comic's), else a new one. A chapter already there in any form the library reads (`.pdf`, `.cbz`, `.zip`, a
  folder of pages) is skipped.
- `comicstracker.py`: comics from comics-tracker.net, read through the site's own JSON (no account): `/api/search` (French
  editions), `/api/editions/by-series`, `/api/editions/<id>/data`, the `/scantrad` page (`__NEXT_DATA__`: the series translated
  issue by issue, and which issues are online). One Nexus title per series' albums (`comics:manga:<series>~t`, « Tome N »), its
  numbered issues (`~n`, « Numéro N »: kiosk magazines), a scantrad series (`~s`, « Titre (Scantrad) ») or a one-shot
  (`comics:manga:<edition>`); the year is in the title (« Absolute Batman (2025) ») so that two series of one name stay apart.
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
  Search: `bqj.scan-manga.com/search/quick.json` (the site's own box); chapters: the title's page (`li.chapitre`), without novels,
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
  `DEFAULT_SITE_URL` is the last address known when the script was written. `--json --site` only looks for the
  site (Nexus runs it every 6 hours and tells the admins when it is down, moved or must be pasted).
  Film cards: the title is read from every link to the film (image `alt`, a `…title` / `…titre` element, the text),
  then from the card around them (its title element or heading), and the year from the card (`<span>2009</span>`):
  the poster link alone gives no title any more (zagziv.com, December 2026). `--title` (Nexus passes the one chosen
  in the search) names the item and the file when the film's page title does not name the film.

## IPTV (`iptv_cli.py` + package `iptv/`)

Not a copy of an owner's script: the IPTV module of Nexus, standard library only.
It reads the public lists of [iptv-org](https://github.com/iptv-org/iptv) (the
`api/*.json` files, the `index.m3u` playlist as a fallback) and the hand-picked playlist of
[Free-TV](https://github.com/Free-TV/IPTV), merged into one catalogue. It never invents data.

```
python3 iptv_cli.py refresh --out /tmp/catalogue.json     # fetch + parse + merge → catalogue
python3 iptv_cli.py check --in /tmp/streams.json --workers 4   # check a few streams
python3 iptv_cli.py resolve --url https://www.youtube.com/@chaine/live   # the live stream of a page (yt-dlp)
python3 iptv_cli.py epg --url https://…/guide.xml.gz --ids TF1.fr,France2.fr --hours 24
```

- `sources.py`: downloads with timeouts, conditional requests (ETag / Last-Modified)
  and a cache in `data/iptv/` (not versioned); mirrors in order, then the cached copy
  when every mirror is down. `IPTV_API_BASE` / `IPTV_PLAYLIST_URL` / `IPTV_FREETV_URL`
  (comma lists; `IPTV_FREETV_URL=off` leaves Free-TV out) and `IPTV_DATA_DIR` override the
  defaults.
- `catalogue.py`: one entry per channel with its streams (deduplicated, http(s) only,
  main feed first), logo, country, categories, languages. Channels on the iptv-org
  blocklist (DMCA / NSFW), adult and closed channels are left out.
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
- `stream_checker.py`: reads at most 64 KB of a stream (the playlist, then its first
  variant) and says if it answers; 401 / 403 / 451 are reported as « géo-bloqué ». A web
  page or a DASH manifest answers but cannot be played: reported unavailable, with the
  reason. A bare MPEG-TS stream counts as available: the Nexus server converts it with ffmpeg
  when it is watched.
  Nexus checks favourites and watched channels first, a few at a time — never the
  whole list.
- `epg.py`: iptv-org publishes no ready-made guide; with an XMLTV address set in
  Nexus (IPTV › Paramètres), the programmes of the catalogue channels are read
  (streamed, gzip accepted).
- Output: JSON lines (`progress`, `result`, `done` / `error`) like the other scripts.
- Tests: `python3 -m unittest discover downloaders` (local HTTP server, no internet).
