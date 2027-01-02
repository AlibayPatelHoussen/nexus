# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# Nexus — rules for every change

Nexus is a self-hosted server panel and media center (backend Node/Express +
PostgreSQL, frontend React + Vite + Tailwind, download scripts in Python in
`downloaders/`). Answer the owner in French.

## Commands

npm workspaces (`frontend`, `backend`); run from the repo root unless noted.

- Dev: `npm run dev` (backend `tsx watch` on :3001 + Vite on :5173). DB schema: `npm run db:migrate -w backend`.
- Frontend checks (in `frontend/`): `npx tsc --noEmit && npx eslint src --quiet && npx vitest run`;
  one test: `npx vitest run src/path/file.test.ts -t "name"`.
- Backend (in `backend/`): `npm test` (jest, needs PostgreSQL); one test: `npx jest tests/unit/foo.test.ts -t "name"`;
  `npm run typecheck`, `npm run lint`.
- Python downloaders: `python3 -m unittest discover downloaders`.
- E2E: `npm run e2e` = `bash e2e/setup.sh` (throw-away PostgreSQL on port 5434 under `/tmp/nexus-e2e`,
  generated media files, a mock TMDB / AniList / MangaDex / IMDb server `e2e/mock-metadata.mjs`, the
  built backend on :3101 serving `frontend/dist`) then `node e2e/run.mjs` (API + Playwright tests, phone
  viewport by default). Users admin/Admin1234, alice/User12345. `bash e2e/setup.sh restart-backend`
  after backend changes, `npm run e2e:stop` to stop. Rebuild the frontend before E2E or screenshots.
  `E2E_CHROMIUM=/opt/pw-browsers/chromium` when Playwright's browser build for its version is not installed.
- CI (`.github/workflows/ci.yml`): lint + typecheck, backend tests with PostgreSQL + Python tests, frontend
  tests, E2E (`npm run e2e`, `E2E_VERBOSE=1`), build. A green `main` triggers the deploy webhook (below).
- Dependencies: Dependabot every Monday (`.github/dependabot.yml`, versions a week old: `cooldown`, not for security fixes); the patch / minor group merges itself
  once the CI is green (job `automerge`, which then starts the CI of `main` by `workflow_dispatch`, since a
  merge by `GITHUB_TOKEN` starts no workflow); a major version waits in its own PR — update the code it
  needs on that PR. `npm audit` stays at 0 (`overrides` in the root `package.json` for fixes a dependency
  has not taken yet).

## Architecture

- **Backend** (`backend/src`): Express routers in `routes/`, logic and SQL in `services/` (plain `pg`
  via `config/database.ts` `query()`, no ORM). Rows are mapped to camelCase API objects in the
  services (e.g. `mapMedia` in `services/media.ts`). Socket.io namespaces in `socket.ts`: live stats,
  terminal (node-pty), download progress. Admin-only areas use `requireAdmin`.
- **Accounts and sessions**: `admin` has everything; `user` accounts get médias, manga, their own downloads
  (queue, socket events and notifications only for the account that asked), automatic downloads (one follow per
  title, the same for everyone — same storage —, owned by whoever switched it on and always told; the other accounts choose « Me prévenir »:
  `follow_alerts`, the job's `options.follow`, `recipients` in `downloadNotifications.ts`), their own settings (appearance, name, password) and the storage (stats
  reduced to `disk` + `mediaStorage`); the frontend hides the rest (`adminOnly` in `components/shell/nav.ts`,
  `AdminOnly` routes). Admin accounts are only made / deleted in the terminal (`scripts/create-admin.sh`,
  `scripts/delete-account.sh`, which keeps the last admin; both are out of Git on purpose — `.gitignore`, kept on the
  server by `deploy.sh` and in the backups — never add them back); `/api/users` makes `user` accounts, the e-mail optional
  (`users.email` null: the name signs in; given, it is kept as typed and signs in too), optionally with
  `expires_at`, and manages the sign-in journal. Password forgotten: « Nouveau mot de passe… » in the account's sheet
  (`PUT /api/users/:id/password`, « user » accounts only, all devices out, double authentication kept; an admin's: `create-admin.sh`).
  A password typed always has its eye: `components/ui/PasswordField.tsx` (`PasswordField`, or `PasswordEye` in a row). Each sign-in opens a device session (`refresh_tokens`: device, IP, place
  from Cloudflare headers via `utils/device.ts`) and is journaled (`login_events`). Tokens carry the session
  (`sid`) and the account's `session_version` (`sv`); `services/sessions.ts` checks them on every request, stream
  and socket (5 s cache, `forgetSessions()` after a change): a new password bumps the version (other devices out).
  Double authentication, opt-in per account (`services/twoFactor.ts`, `utils/totp.ts`; Réglages `TwoFactorGroup.tsx`): `login` answers
  `{ codeRequired: true }` (200, no tokens) when the password is right without a code, the page then sends the three together; the
  app's key sealed (`utils/seal.ts`, from `JWT_SECRET`, also the IPTV relay's addresses), a code taken once (`totp_last_step`), 5 wrong ones
  per account in 15 min, recovery codes hashed and never limited; switched on = other devices out; `WRONG_CODE` / `CODE_USED` are 401s that say
  nothing of the session (`TYPED_WRONG` in `services/api.ts`); off without a code: an admin for « user » accounts, `scripts/two-factor-off.sh` for any.
  Each `user` account's access (`users.can_media`, `can_iptv`: « Médias + IPTV », « Médias », « IPTV seulement »)
  is enforced by `requireMedia` / `requireIptv` (routes, streams, socket `guard('media')`) and followed by the
  frontend (`components/shell/access.ts`: `useAccess`, `canSee`, `need` in `nav.ts`, `Need` routes). Nexus opened at
  the IPTV's own address (IPTV settings `publicUrl`, given by `/api/health.iptvUrl`, or any `iptv.` host) shows the
  IPTV and the settings only; « IPTV seulement » accounts are sent there. « user » accounts (and accounts without the
  media) have the IPTV apart: its own iPhone tab and sidebar section « Télévision » (`iptvTab`); admins find it under Médias.
- **Database**: `backend/src/db/schema.sql` is the full current schema (fresh installs); every change also gets a
  numbered file in `backend/src/db/migrations/` (see its README). Both must stay in sync.
- **Search**: every text search goes through `utils/search.ts` `searchSql` / `searchSqlAt` (SQL `nexus_fold()`: lowercase, no
  accents, ligatures spelt out, punctuation → space; matched without spaces, trigram indexes `idx_*_fold`; as typed too, for CJK).
  With `fuzzy` (library, Jarvis) every word typed must be in the title, words of 4+ letters by `word_similarity` ≥ 0.6, numbers and
  short words as typed; exact matches first. The frontend's lists filter with `textMatches` (`utils/index.ts`, same folding).
- **Media library**: `services/scanner.ts` walks the media folders, looks titles up on TMDB / AniList /
  MangaDex (names read by `utils/titleGuesses.ts`: every reading, the likeliest first — `searchTMDB` takes the title called exactly
  that, else the best answer to the first one; a film / series whose match does not fit its name is looked up again once,
  `meta_checked_at`; `[tmdbid-N]` in a name decides, unless Nexus wrote it: a renamed title is read by its first name, `media_renames`, and
  renamed again once put right, `MediaScanner.corrected`) and upserts `media_items` / episodes / chapters (MangaDex: `pickManga` — title closeness, derived works last
  unless named and never winning a near tie, the folder's last chapter vs a finished work's `lastChapter`, near ties to MangaDex's
  relevance order; the names anime-sama gives the work, kept by anisama.py in the folder's `.nexus.json` (`anime_sama.names`), are
  searched too and the best one counts; a wrong
  match is fixed by an admin with « Pas le bon titre ? » on the manga's page — `services/mangaMatch.ts`, `match_manual`, never looked up again).
  Comics (comicstracker.py): their folder's `.nexus.json` « comics » (`services/comics.ts` `comicsHint`) makes the row (`saveComic`:
  title, cover, year, `origin = 'comics'` → « Comics » pill / shelf, never MangaDex); chapters named « Tome N » / « Numéro N » keep
  that name (`chapterTitle` → `chapters.title`; « 9 tomes » `chaptersCount`). Their synopsis / genres, without key
  (`services/comicsInfo.ts`, after scans and daily, `books_checked_at` / `gcd_checked_at`, a month before asking again): Google Books
  by the albums' ISBNs (`googleBooks.ts`, French synopsis), then the Grand Comics Database (`gcd.ts`, API v2, 30 requests an hour
  anonymous — one every 125 s —, `GCD_API_TOKEN` optional): the French album by its barcode (= ISBN-13; the GCD keeps the ISBN as
  printed, hyphens anyhow), then its ISBN hyphenated / ISBN-10 (`isbnLookups`), else the original series' first issue (`vo`); never
  in tests (`enrichComicsSoon`), `COMICS_INFO=off`.
  Episodes' titles / stills / synopsis come from the show's TMDB series (`fillEpisodesFromTmdb`, per season; animes too — their
  `tmdb_id` unless `tmdb_kind = 'movie'`, `absolute`: one-folder numbering past TMDB's season 1 goes on in its next seasons —, again
  when `linkAnimesToTmdb` finds the series; quick scans only for seasons still missing a title or a still: `onlyMissing`).
  Library folders are watched (`services/libraryWatch.ts`: inotify, 3 folder levels, new folders followed; hidden / `.part` files
  ignored): a change by hand, once the folder is quiet 60 s (10 min at most), gets the quick scan a library page opening does
  (`libraryScan.ts` `quickScan`: prune + scan, known titles not looked up again); never on an empty or missing library folder
  (a disk not mounted); `LIBRARY_WATCH=off`.
  Nothing is forgotten on a doubt (`services/missingTitles.ts`): a title goes only when the system says its file does not exist, never
  when the library's folder is missing / empty or when half of it (2 titles or more) or 50 titles go at once — a disk that is absent —;
  « Nettoyer » (`GET|POST /api/media/prune`, the admin confirms the number) forgets those. A folder or file that cannot be read is skipped,
  not the scan (`ScanReport`: `kept`, `unreachable`, `failed`, told by « Analyser », `hooks/useLibraryScan.ts`). Full scans and
  « Nettoyer »: admins (Jarvis' tool too); the quick scan of a page opened: everyone.
  In Scans a cover always fills the book's front (`Artwork cover`). Background enrichment (`services/imdb.ts`,
  `services/artwork.ts`, after scans and daily): IMDb ids + ratings from the official dataset, Apple
  TV-style artwork (textless key art, title logo) from TMDB `/images`. Remote artwork is never sent to
  the browser directly: `services/images.ts` + `routes/images.ts` proxy and cache it
  (`/api/images/media/:id/:field`); `services/cacheCleanup.ts` empties that cache and the manga pages' (`pageImages.ts`) daily
  (a hit moves the file's date: `markUsed`; images no row shows go after 14 days unused, chapters gone at once, 2 Go caps, LRU).
- **Film versions**: films with the same TMDB id are one title, like Jellyfin's versions: `media_items.version_of` → the
  title (the file added first), set by `services/filmVersions.ts` `groupFilmVersions` (after each film scan and at start; a file
  that becomes a version gives the title its users' progress / favourites / ratings); `handOverVersions` before a title's row
  is deleted (prune, `forgetPaths`, « Supprimer cette version » = `DELETE /api/media/:id?only=1`): the oldest version takes over
  with that data. Every list hides versions (`version_of IS NULL`); `getById` of any of them gives the title with `versions`
  (label from the sound tracks + picture, « VF · 1080p »); progress and favourites go to the title (`titleOf`). The scanner
  reads every video of a film folder (extras aside) and `[tmdbid-N]` folders. Frontend: `components/media/filmVersions.ts`
  (`pickVersion`: chosen per film `nexus-version:<id>`, else `nexus-audio`, best picture), « Version » pull-down in `DetailHero`,
  « Versions » group in `MediaDetailPage` (long press: delete), `PlayerPage` `?v=`, « Version » section of the player's language panel.
  Episodes too (`services/episodeVersions.ts`): same season + number in a show (« VF/Saison_1 » / « VOSTFR/Saison_1 », « Saison1 — VF »)
  = one episode, `episodes.version_of` → it (`groupEpisodeVersions` at the end of `scanShowEpisodes`, after a renamer merge and at
  start; `handOverEpisodes` before an episode row is deleted); `getById` lists the episodes with `versions` (labels from the folders /
  names, no probe) and `versionLanguages`; progress / « vu » go to the episode (`episodeOf`). Frontend: the language per series
  (`nexus-version-lang:<id>`, `pickEpisodeVersion`), the hero's « Version », « Lire en VOSTFR » in `EpisodesSection`, `?ep=&v=`.
- **Downloads**: `services/downloadScripts.ts` runs the Python scripts of `downloaders/` in `--json`
  mode (argument arrays, validated values, minimal env, own process group: a job ends when its script does, what it leaves
  — ffmpeg holding its output — is killed; ffmpeg reads with `-rw_timeout`, `nexus_cli.FFMPEG_RW_TIMEOUT_S`); `services/downloads.ts` keeps the queue (jobs at once: `app_settings('downloads').parallel`, 1–8, Réglages ›
  Bibliothèque `ParallelRow`, else `DOWNLOADS_PARALLEL`, else 2),
  `follows.ts` auto-downloads new episodes (every title every 6 h; anime-sama's home « derniers ajouts » read every 10 min by
  `anisama.py --latest`, a followed title showing with a new card is checked at once — `checkLatest`; comicstracker.py's `--latest` too:
  a followed scantrad series with a new issue online), `downloadNotifications.ts` + `push.ts` send web push.
  anisama.py: anime-sama.tv (found from anime-sama.to's « transfert » page, `resolve_base_url`); a season's players are in its
  page (`var eps1 = ["lien:<id>", …]`, `epsMeta` hosts, `epsJeton`: `_episodes_in_page`), each address asked only when downloading
  (`resolve_lien`: `/api/lien.php?j=<token>&l=<id>`, the page again for a token past its day); `episodes.js` as a fallback.
  Its episodes go to the anime's folder already there (`_anime_root`: `--folder`, else `.nexus.json` `anime_sama.slug`, else
  `series_folder(…, merge=False)`, else another of its names), never merging folders (the renamer does, progress kept: `titlesOfFiles`
  adds the titles of the same TMDB series).
  One show = one folder, whatever the site: a series / anime download goes to the library show's folder — the title it was asked from
  (`media`), else `libraryShowFor` (same TMDB series: movix's id, a torrent card's `tmdb_id`; else the only show of that name, either
  library) —, given to every show script (`SHOW_SOURCES`) as `--folder` (`options.folder`, ignored by `findDuplicates`;
  `nexus_cli.library_folder`, `series_folder(folder=)`: a plain folder name of `--dest`, else found as before).
  The same for a manga's chapters (`MANGA_SOURCES`; `libraryMangaFor`: the only manga of that name — title, original title or
  folder —, never a comic: comicstracker.py finds its own): `nexus_cli.manga_folder`; a chapter there in any form
  (`chapter_there`: .pdf, .cbz, .zip, folder of pages) is skipped. The scripts' `.nexus.json`: `title_hint` / `save_title_hint`.
  Comics: `comicstracker.py` (comics-tracker.net, source `comics`, ids `comics:manga:<series>~t|~v|~n|~s` or `comics:manga:<edition>`,
  one title for the series the site opens anew each year when they go on with one numbering: `runs`,
  `.cbz` per album / issue, `.nexus.json` « comics » next to them); Scans' sites are anime-sama + scan-manga + comics-tracker, a comic's first (without scan-manga).
  `downloaders/` are copies of the owner's scripts with a non-interactive mode.
  `scanmanga.py` (www.scan-manga.com, ids `scanmanga:manga:<n>~<name>`, .cbz; source `scanmanga`, in the searches, not in the
  follows): starts Xvfb itself while Chrome runs (`screen`) — nodriver's Chrome gets the session, curl_cffi uses it (same User-Agent + client hints, Chrome's own: never disguised, Cloudflare then refuses the owner's tick), a chapter's human check is never ticked by it.
  Its human check is passed by an admin from Nexus (`services/siteCheck.ts`, `/api/downloads/check…`, `CheckBanner` / `CheckSheet`): an error with
  `check: true` pauses the scan-manga jobs (`progress.check`, `holdForCheck` / `resumeAfterCheck`), tells the admins once (`app_settings('scanmanga_check')`);
  `scanmanga.py --verify` sends Chrome's window (`check:screen`) and gets the person's taps on stdin — only theirs, never one made by the code;
  once passed (`passed`), it reads the job's chapters left in the same window (`READ_DIR`, taken by their download; Chrome opened again is refused), then the jobs go on.
  Torrents (aria2): `oxtorrent.py` (OxTorrent) is also the engine of `torrent911.py` (Torrent911, same torrent pages: `use_site`
  gives the site's ids `torrent911:<kind>:<n>-<name>`, address, kept address `data/torrent911.json`; its result cards have no size /
  seeds, the matching ones' pages are read, `fill_cards`). The backend treats both alike (`isTorrent`, `TORRENT_SOURCES`): one job per
  torrent, the versions sheet (`TorrentSheet`), and the same film / episode on both sites is one `item` (site prefix dropped):
  « Déjà téléchargé en … » / « Remplacer » across them. The sites give a magnet only: `trackers.py` (`Swarm`) is the one tracker aria2 is
  given, on 127.0.0.1, and asks every tracker at once (the magnet's + the day's public ones, UDP and HTTP; public addresses only), plus a DHT
  entry; the queue shows its `note` (« Recherche de sources… », `progress.note`) and, when nobody comes, why (`nobody_comes`: 1 / 5 / 10 min).
  « Télécharger » on a library series / anime / manga (`pages/downloads/LibraryDownloadSheet.tsx`, `services/libraryDownload.ts`,
  `GET /api/downloads/media/:id/target?source=`): the sites of its kind (`SITES_FOR`: series movix / OxTorrent / Torrent911, animes
  anime-sama too, mangas anime-sama / scan-manga), first the one its files came from (`originOf`: latest download with a file in its folder,
  renames followed, else its `.nexus.json`), « Site » switches; the title is found by its TMDB id (movix ids, torrent cards' `tmdb_id`),
  else by name (`pickResult`). The site's sheet goes inside (`SheetFrame`: buttons portalled to the footer) with the library's episodes
  (`libraryEpisodes`: season, number, languages from the names, else from the download that made the file — `originsOf`, renames
  followed —; none = all; also in the details of a show found by a search, `detailsWithLibrary`): `done` in `StandardSheet`, « Déjà dans la bibliothèque »
  in `TorrentSheet`, opened on the next season (`pages/downloads/library.ts`); a manga's chapters too (`libraryChapters`: number, versions;
  albums only on comics-tracker; `chapterInLibrary`: the same edition when the site has several). The job gets `media`: `dest_path` = the folder holding
  the title (an anime from movix stays with the animes; `libraryKind` picks the library rescanned). Follows keep `followTarget`.
  movix.py: API calls from a movix page (`MOVIX_SITE`, movix.ninja since December 2026; `PageApi`); VF, VOSTFR, else VOSTA (original sound,
  English subtitles; `VOSTA/` folders, `LANG_FOLDER` in `utils/libraryFolders.ts`). `download_title`: every source's picture is read, the best
  is taken (`Title`: `order`, `WANTED`; 1080p by default, `--quality max` = the finest; the next one when it stops): the streams whose
  sound can be chosen (purstream's « MULTI », Vodix through the watch page; a film keeps the French sound too), the players' pages (vidzy
  refuses what has not its first playlist's signature: `nexus_cli.signed_like`) → VO: the VO players of movix's page (`take_vo`, `VO_PLAYERS`: Vidy, Vidlink, Videasy; what no
  French source has, many Indian titles; TMDB answers in place of their page's copy of it, often down: `TMDB_COPY`; Vidy's other servers with the
  original sound picked in its menu when one says nothing: `NEXT_SERVER`, or plays another film of that name, told by its length:
  `_right_length`). Subtitles beside the video (`_find_subtitles`: the playlist's, Vodix's, subs.wing.st's,
  Vidlink's); none = nothing downloaded, the message says why. A dead player is left at once (`_player_gone`).
  One file per film: a language asked when the other is there joins its file (`add_language`: only the missing sound when
  the file is Vodix's video, else the film again from Vodix with both sounds, same path); subtitles `.fr.srt` then.
  In the sheet (`DetailSheet.tsx` `StandardSheet`, movix only): « Qualité » (1080p | 4K / 1440p) when the details' `more` has better for what
  is chosen (`options.quality`), « Remplacer » when all that is chosen is there (`options.replace`; `services/downloadFiles.ts` `filesToReplace`, looked at
  when the job starts: the library's file in that language — never one known to be in another —, `--replace`; a « user » account: the
  files it downloaded itself), « Toutes les saisons » (one job per season). The queue says what was obtained
  (`progress.qualities`, `items_kept`: « 3 gardés : rien de mieux sur movix », `outcome` in `QueueView.tsx`), so does the notification.
  « Remplacer » on a library film (its page, a version's menu, a card's menu for admins; `components/media/replaceStore.ts` → `ReplaceSheet` in the shell):
  the same `LibraryDownloadSheet`, movix only, by its TMDB id — never by name; none = no button —, with its `files` (`libraryFiles`: language, the picture
  it really shows — `pictureShown` in `filmVersions.ts`, the twin of movix.py's `grade` —, whether this account may: `canReplaceFilm`, `replaceable`). The job's
  `media` is the file's own id (`options.film`): that very file gives way; `filmChoice` in `pages/downloads/library.ts` says replace, add the language, or why not.
  The films site and movix move domains: `films.py` / `movix.py` keep the working address in `downloaders/data/<films|movix>_site.json`
  and follow the site themselves (`site_url()`; films: redirect, « nouvelle adresse » page, front page, addresses seen before; movix: redirect,
  else the address its official page gives — movix.online, « Nos URLs » —, never a domain that page lists as a clone or blocked,
  its API read in the site's own script (`api_of`); never private hosts); admins see / paste it in Réglages › Bibliothèque ›
  Site de films / movix (`services/sites.ts`, `GET|PUT /api/downloads/<films|movix>-site`, `pages/settings/SiteRows.tsx`).
  After each run of the script (`onScriptEnd`) and every 6 h (`--site`; movix's also calls its API through the page), `syncSite`
  compares the file's `ok` / `url` with what admins were told (`app_settings('<films|movix>_site')`) and pushes « en panne »,
  « nouvelle adresse », « à toi de jouer », « ça remarche » once per change (movix answering but its API refusing every call of a
  run, `why: api`: « movix en panne » only).
- **IPTV**: `downloaders/iptv/` (standard library only) builds one catalogue from the iptv-org API and the
  Free-TV playlist (`freetv.py`), checks streams, and looks up the stream behind a YouTube / Twitch /
  Dailymotion live page with yt-dlp (`resolver.py`). A channel is in each country its streams are for (`OnePiece.us@FR`: the French
  version of `OnePiece.us`): only the names of iptv-org's own lists say it (`sources.read_lists`, the project's archive, `IPTV_LISTS_URL`);
  channels arranged in another way = `CATALOGUE_VERSION` + 1 (made again at once), favourites follow their stream (`followMoves`). `services/iptv.ts` keeps it in the `iptv_*` tables
  (priority countries first; every hour `iptv_cli.py changed` asks the sources
  with conditional requests, and the catalogue is refreshed as soon as one published a new version, daily at the latest); `services/iptvProxy.ts` relays streams
  through sealed addresses (`sealUrl` / `openUrl`, AES-GCM: a stream address, which may hold a subscription's name and password, never
  reaches the browser nor the logs). A stream that plays with sound
  only (MPEG-2, HEVC…) is converted live by ffmpeg, which reads it through the relay
  (`services/iptvConvert.ts`; the player's side is `pages/iptv/picture.ts`). Pages in `pages/iptv/`.
  Which streams work (`services/iptvChecks.ts`): known per stream (`iptv_stream_checks`, by the md5 of its address, never the address), a channel's
  `status` comes from its streams' (`settle`: one works = « Marche », all failed = « En panne », else « pas encore testé »). A stream works when its
  pictures came (`stream_checker.py`: playlist, variant, key, 8 KB of a segment) or when somebody watches it (`recordWatch`). Asked in the background
  (`checkDueChannels`, faster while channels were never tested: `nextPassMs`), for one channel (« Flux » in the player, each stream's state, a tap plays it) or a
  whole list by an admin (« Tester maintenant », `startCheckRun`, `/api/iptv/checks`, one at a time); « Mes chaînes » only when one is opened.
  Optional VPN for the IPTV only (`services/iptvVpn.ts`): with `IPTV_PROXY` (the local HTTP proxy of wireproxy,
  installed by `scripts/iptv-vpn.sh`), the relay (`iptvFetch`, undici ProxyAgent) and the Python module (HTTP(S)_PROXY)
  go through it, nothing else of Nexus; VPN down = IPTV stops, never direct. Admins switch it off / on in the IPTV
  settings (`vpnEnabled`).
  « Mes chaînes » (`iptv_my_channels`, `services/iptvMyChannels.ts`): channels added by admins with their stream link
  (one, or an M3U list parsed on the server), written into `iptv_channels` as `my-<id>` with `mine_rank` (first in their
  country, kept by every refresh, never checked in the background). The link may hold credentials: never sent to a
  browser (host only). Their logo, when none is given: the same channel (name without HD/FHD, same country) in the
  catalogue, else in iptv-org's whole database (`logo_index`, kept in `iptv_meta('logos')` at each refresh).
- **TV apps** (`app-tv/`: `README.md` plan, `DESIGN.md` the look approved by the owner, `API.md` the contract; Roku in BrightScript, Google TV /
  Android TV in Kotlin, LG / Samsung a page in TypeScript): only the media that can be watched, the IPTV and a small settings screen. The server prepares the screens, French texts
  included (`routes/tv.ts`, `services/tv/`: `pages.ts` shelves, `title.ts`, `play.ts` — the file as it is when the television reads it, its `caps` sent at
  `/api/tv/start` and kept in `tv_devices.caps`, else remux / transcode —, `live.ts`, `cues.ts` subtitles drawn by the apps, `pictures.ts` pictures cut and rounded,
  `choices.ts` language per account in `tv_choices`): a change there reaches the three apps without a new version of them, so an answer keeps the shape
  of `API.md`. The arrows only choose, « OK » does (a moment of a film, a channel around): the owner's rule. Sign-in by a code (`services/tv/login.ts`, `routes/tvAuth.ts`, migration 035; the phone's side `pages/tv/`, « Réglages › Télévision »): a device
  session of its own (`tv_devices`, 180 days sliding) which only reaches `TV_PATHS` (`middleware/auth.ts`) and never has an admin's rights.
  Roku app (`app-tv/roku/`, its README: what a Roku does its own way): given by `services/tv/app.ts` as a .zip with `nexus.json` (`addresses`, home first;
  `build` = hash of its files, another one = `update` at `start`), put on the Rokus of the network by `services/tv/install.ts` (their developer page: digest,
  password sealed in `app_settings('tv_roku')`; the phone's `useInstallApp.ts` / `InstallApp.tsx`), renewed from the television (`/api/tv/app/update`). Checked with
  `npm run check` in `app-tv/roku/dev` (own packages: `npm ci` there) and tried on its simulator (`sim.mjs`, made to do what was seen on a real Roku: `AS_ON_ROKU`; also « Roku app » in `e2e/run.mjs`); a name with a
  capital that the app sends goes in `NAMES` (`middleware/tvNames.ts`): the television sends it in small letters.
  Android app (`app-tv/android/`, its README; Compose without its focus: pages and pieces are plain objects that get the keys, Media3 in `player/Exo.kt`): built by the CI
  (job `android`, only when its files changed: `nexus-tv-<first 12 of their Git tree>.apk`, unsigned, in the release `tv-android` once on `main`), taken by each server for its own
  version (`dist/build-info.json` `tvAndroid`, `services/tv/android.ts`), given with its addresses inside and signed there (`apk.ts`, APK signature v2, key sealed in
  `app_settings('tv_android')`: lost = the televisions install it again); `versionCode` never moves. A new television takes it at a short address (`POST /api/tv/app/link` →
  `/tv/<6 digits>`, an hour). Checks: `./gradlew lintRelease testDebugUnitTest assembleRelease` (Android SDK), then `dev/television.mjs` on a virtual Android TV (the CI's; without KVM it runs too, slowly: `SLOW=2`). On no store, never (the owner's choice).
  LG / Samsung app (`app-tv/web/`, workspace `@nexus/tv-web`, its README; Preact, hls.js): a page given at `/tele/` (`services/tv/web.ts`, `routes/tvWeb.ts`, its own CSP:
  http at home), opened by « Media Station X », an app of their stores where the address is typed once (`/msx/start.json`, then `/msx/nexus.json` at each start; `POST /msx/stay`:
  back there without Nexus opening again), or by the television's own browser (`toTele`; `/?web` = the usual interface). Built by `deploy.sh`; `data-build` = its version, an older page
  loads itself again. Written for browsers that never change (Chromium 38, LG of 2016): no `var()` / `grid` / `gap`, colours `ink(…)`, what a language lacks in `src/old.ts`;
  what each year plays: `src/player/caps.ts`. `npm run lint|typecheck|test --workspace=app-tv/web`, every screen in pictures `node app-tv/web/dev/television.mjs`, « LG / Samsung app » in `e2e/run.mjs`.
- **Transfers** (Aperçu › Transferts, admins): `services/transfers.ts` + `routes/transfers.ts` keep files sent from one
  device in `TRANSFERS_DIR` (default `transfers/` of the installation, out of Git and backups) under their id, 7 days
  (`TRANSFERS_KEEP_DAYS`); socket namespace `/transfers` (`transfer:added` / `transfer:removed`, the sending page knows
  itself by `X-Nexus-Client`), push « Fichier reçu » to the other devices (`sendPush(…, { exceptSession })`), hourly
  clean-up. The file manager's `/api/files/zip` streams folders / selections as a stored .zip (yazl,
  `services/zipDownload.ts`). Downloads name files with `utils/contentDisposition.ts` (UTF-8 `filename*`).
  Frontend: `pages/dashboard/TransfersGroup.tsx`, `components/shell/TransferToasts.tsx`, `hooks/useUploads.ts`
  (progress, « Annuler », drag & drop), `components/files/UploadRows.tsx`. Every download goes through
  `utils/saveFile.tsx` with a link built inside the tap (`hooks/useStreamToken.ts`, token fetched ahead): in place in a
  browser; in the iPhone home-screen app the share sheet (≤ 1 GB) or the in-app browser sheet — never a page opened
  first and filled later (it stays « about:blank » there).
- **Episodes watched** (séries / animes, per account): `watch_history` (the player's progress; completed past 90 %), plus
  « Marquer comme vu / non vu » (`services/watchedEpisodes.ts`, `POST /api/media/:id/episodes/watched`; non vu deletes the row).
  `components/media/watchState.ts` (watched, `next` = in progress else after the furthest watched, specials aside) drives the play
  button (`MediaDetailPage`) and `PlayerPage` without `?ep`; long-press menu and « Sélectionner » in `EpisodesSection`
  (iPhone toolbar `components/ui/SelectionBar.tsx`, shared with the chapters). Admins delete episodes (each with its versions and subtitles) or chapters there too, one or a selection (`deleteEpisodes` / `deleteChapters` in `services/libraryDelete.ts`, `POST /api/media/:id/episodes|chapters/delete`, `useDeleteParts` in `components/media/mediaActions.tsx`, sudo password when needed): the title, its downloads and its follow stay.
- **What was seen outlives the files** (progress, « vu », « lu », « Ma liste », ratings): whatever deletes the row of a title, an
  episode or a chapter (Nexus, a scan, « Nettoyer », the renamer), the triggers `remember_seen` (migration 038) copy what each account
  had of it to `seen_memory`. `services/seenMemory.ts` `recallSeen` gives it back (the scanner when it adds a film, an episode or a chapter
  and at the end of each scan; the renamer after a merge) to the title that returned: same TMDB id and kind, AniList or MangaDex id, else the
  same folded name with no other id and a year apart at most; then the season and number. Given back = out of the memory: « non vu » stays.
- **Reading progress** (mangas, per account): `read_history` (page reached per chapter, `completed`), `services/readProgress.ts`
  (`GET|POST /api/media/:id/reading` « Marquer comme lu / non lu » — non lu clears that number in every version —,
  `POST /api/media/chapters/:id/reading` from the reader, debounced; the last page = read). Frontend:
  `components/media/readingState.ts` (read numbers across versions, `next` = chapter being read at its page, else the one after
  the furthest read) → « Commencer / Continuer · Chapitre N / Relire » in `MediaDetailPage`, « Lu » / « Page X sur Y » rows,
  long-press menu and « Sélectionner » mode in `ChaptersSection`; the reader opens at `?page=N`.
- **Mangas offline** (PWA, « Hors ligne » in `components/media/ChaptersSection.tsx`, off by default):
  `services/offlineManga.ts` keeps, per title, the next chapters from the one read last (`wantedChapters`, 5 / 10 / 25 /
  all) and the chapters chosen one by one (`index.manual`, ↓ on a row: kept until removed; marked only once every page is stored — a full
  device stops with « Plus de place », `checkKept` at start downloads what the system took back) in the reader's Cache Storage (`services/readerCache.ts`, same page keys; kept chapters are pinned out of its LRU
  via `services/offlineIndex.ts`, localStorage) plus each title's JSON and each chapter's page list (manifest) or whole
  PDF; the reader uses them first (`getChapterPages`, `usePdfDocument`), `mediaService.getById` falls back to them, the
  Scans library (/manga, « Manga » before) shows « Sur cet appareil » without a connection. `public/sw.js` keeps the app shell (`app-files.json`
  from the Vite plugin, cache `nexus-app-<version>`, matched with `ignoreVary`) and the kept titles' artwork, only
  while a title is kept (page → SW message `offline`). Only Nexus refusing the session (401 on the refresh, `sessionRefused` in `services/api.ts`) signs out: no connection, a server restarting (500 / 502 / Cloudflare 52x) or 429 never does.
- **Films / episodes offline** (PWA, chosen one by one, kept until removed): the round ↓ of a film's `DetailHero`, « Garder sur
  cet appareil » in an episode's menu (`EpisodesSection`, badge on its still), `components/media/deviceVideo.tsx`.
  `services/offlineVideo.ts` puts the file itself (the version the player would pick; only files played as they are — `play-info`
  `direct`) in Cache Storage `nexus-offline-videos` under its path (`videoKey`), the title's JSON beside the mangas' (`media/<id>`),
  the list in localStorage (`offlineIndex.ts` `readVideos`); `public/sw.js` answers `/api/files/stream?path=` for a kept file from
  the device, Range parts included (jumps offline). Offline: `getById` falls back to the copy, `PlayerPage` plays with a placeholder
  stream token, the libraries show « Sur cet appareil »; a file the system took back is downloaded again (`checkKept`).
- **Names for Jellyfin** (`services/renamer.ts`, `routes/rename.ts` → `/api/library/rename`, admins; UI
  `pages/settings/RenameRows.tsx`): films `Titre (Année) [tmdbid-N]/Titre (Année).ext`, shows `Titre (Année) [tmdbid-N]/Season NN/Titre
  SNNEMM.ext`. `planRenames` (preview) / `applyRenames` (under `MediaScanner.exclusive('rename')`): files moved (sudo fallback),
  then the rows in one transaction (same ids: progress, favourites); a folder made again by a script for a title already renamed
  joins it (`mergeInto`). Every move in `media_renames` by batch (`undoRenames`); `app_settings('rename').auto` (on by
  default) renames each finished download (`onDownloadFinished`). Never: files playing / written < 2 min, folders being
  downloaded. `downloads.removeReplaced` follows renamed paths; `downloaders/nexus_cli.series_folder` prefers Jellyfin-named folders.
- **Security**: secrets only in `backend/.env` (Nexus refuses to start without `JWT_SECRET`); the file manager never
  reads or changes secrets and leaves the Nexus folder read-only (`assertAllowed` in `services/files.ts`, code
  `PROTECTED_FILE`); « user » accounts read the files of the library folders only (`utils/libraryFolders.ts` `isLibraryFile`, links
  followed), never the rest of `MEDIA_ROOT` (`/media/scripts`); files are sent by `utils/sendFile.ts` (`send`: opened first, so an
  unreadable one is an answer, not a crash; closed when the reader leaves), never `createReadStream().pipe(res)`; logs never hold a
  `token=`; a wrong current password is `WRONG_PASSWORD` (`passwordLimiter`, per account); `trust proxy` = loopback (cloudflared on this machine); http visitors via Cloudflare are
  redirected to https; JSON bodies 1 MB (11 MB for `/api/files/write` and `/api/iptv/my-channels/import`), uploads 5 GB per file (20 GB per
  transfer); passwords 8–72 characters. Addresses chosen by a page, a playlist or a user (images proxy, IPTV relay / checks, push, scripts) never reach the server's network: `utils/netGuard.ts` (every resolved address public, IPv4 in IPv6 too, each redirect checked; `IMAGE_PROXY_ALLOW_LOCAL`, `IPTV_ALLOW_PRIVATE` for tests) and `nexus_cli.public_url` / `safe_get` / `guard_browser_requests` in `downloaders/` (`NEXUS_ALLOW_PRIVATE=1` for tests); a poster sent back by the browser is only the signed `/api/images/remote` form (`acceptPoster`). The relayed / proxied bodies get a fixed Content-Type, `nosniff` and a sandbox CSP. Cast devices get a short token for one file (`generateCastToken`, `typ: 'cast'`). A device is known by its httpOnly `nexus_device` cookie (`login_events.device_key`), not its User-Agent. Push endpoints: known push services only (`PUSH_SERVICE_HOSTS` adds some), tied to a live session, 20 per account. Heavy work (searches, ffprobe, subtitles, CBZ, IPTV checks) is shared per key and limited (`utils/slots.ts`). Backups:
  `scripts/backup.sh` (nightly and before pending migrations: pg_dump + settings to `/var/backups/nexus`; with
  `backup.sh drive`, each one also encrypted (gpg) to Google Drive through rclone, `drive.file` scope, token and
  passphrase in `/etc/nexus-backup`; with `backup.sh serveur`, a restic copy of the whole server (minus `/usr`, caches,
  venvs / node_modules, media files, files > 1 GB) plus a manifest in `/var/backups/nexus-server`, made on the server first
  (`depot/`, never sent straight: one stuck upload made restic drop the whole night) then sent to Drive by rclone, data → index
  → snapshots → deletions, 4 h a night at most, going on the next night; rebuilt on a new machine by `scripts/restaurer-serveur.sh`).
- **Deploy**: GitHub webhook `routes/deploy.ts` only writes a request file; `scripts/auto-deploy.sh`
  (systemd path unit) runs `scripts/deploy.sh` outside the app (build, `scripts/migrate-db.sh`, restart; it also keeps
  `/etc/logrotate.d/nexus` from `scripts/logrotate.conf`: pm2's logs in `logs/` daily, 7 kept, compressed, copytruncate).
  The version in place (packages, builds) is kept in `.previous/` meanwhile: any failure, or a new version whose `/api/health` does
  not answer, puts it and its commit back (`go_back`; exit 3 = did not answer, not tried again by auto-deploy.sh). The database is not
  taken back: a migration must keep the previous version working. Tested on a made-up server by `tests/unit/deployScript.test.ts`.
  GitHub's `main` always wins (owner's choice): files changed on the server never hold an update back, `set_aside` copies them to
  `logs/local-changes/<date>/` first; that and every update not installed is told to the admins by push (`logs/.deploy-notices` → `services/deployNotices.ts`).
  Node.js: 26 LTS on the server and in the CI (`scripts/node-upgrade.sh [major]`: runs as its own systemd unit `nexus-node-upgrade` —
  Nexus, hence its Terminal, restarts during it —, NodeSource, `pm2 update`, deploy.sh under the auto-deploy lock);
  @types/node follows the server's major (Dependabot ignores ≥ 27); undici ≥ 7 needs `proxyTunnel: true` for the IPTV VPN.
  Settings › Version compares interface and server commits. Réglages › Serveur « Écran du serveur » (admins): the same pattern —
  `services/serverScreen.ts` (`GET|PUT /api/system/screen`) only writes `logs/.screen-request`, the root unit `nexus-server-screen.path`
  (`scripts/server-screen.sh`, installed by deploy.sh when `sudo -n` works, else once by hand) runs setterm on tty1 and answers in
  `logs/.screen-state` (written through a renamed new file, never a link); the last choice again at boot, and « off » again every
  minute (`nexus-server-screen-keep.timer`: the console lights up by itself on a kernel message, the login prompt redrawn, a key).
- **Memory**: pm2 starts Nexus again above 500 MB (`max_memory_restart` in `ecosystem.config.cjs`: the films being watched are cut), next to Node's own
  limit, glibc's settings (converted pictures give their memory back) and libuv's 8 threads. So no file is ever held whole for a part of it: an archive is its
  table of contents, then one page (`services/chapters.ts`); a big list has one value per line (`utils/jsonLines.ts`: the IPTV module's catalogue and guide).
  Pictures are converted a few at a time (`slotLimiter`): more at once, and every file being read waits behind them. Past 80 % of the limit the log says
  what fills it (`utils/memoryWatch.ts`).
- **Frontend** (`frontend/src`): React Router pages in `pages/` (lazy, except Aperçu / login; `vite.config.ts` puts the libraries
  the shell needs in `react` / `motion` / `libs` chunks, kept in the cache across deploys — a library of one page stays out of them), React Query for server state,
  Zustand (`stores/authStore.ts`: session, appearance), API calls in `services/`. Shell:
  `components/shell/` (`AppShell` picks the desktop sidebar or the iPhone tab bar via `useShell().device`;
  iPhone: `TabKeepAlive` keeps each tab's page alive, each in its own framer `LayoutGroup` — a `layoutId` is per tab; the tab bar
  goes away while the keyboard is up (`hooks/useKeyboardOpen.ts`: a text field focused on a touch screen; no room kept for it then);
  `Page` is the scaffold every page uses: toolbar / navigation bar, large title, `hero`, `leading`,
  `barOverride`). Design system: `design/tokens.css` (all colours, radii — `rounded-card | group | control | sheet | glass | sidebar | pill |
  menu | menu-item | small | tiny` —, glass materials),
  `design/motion.ts` (springs), `index.css` (glass / bar utilities, shelves), `components/ui/*`,
  `components/media/*` (Hero billboard, MediaRow shelves, MediaCard, DetailHero, EpisodesSection).
  `cn()` in `utils` is tailwind-merge extended with the custom type scale, radii and sizes (`min-h-control`…).
  Errors: `components/ErrorBoundary.tsx` around each page (`S` in `App.tsx`, reset by the address) and the whole app; a chunk
  missing after a deploy reloads once (`reloadForUpdate`); `services/clientErrors.ts` sends render errors and uncaught ones
  (not axios / play() / aborts) to `POST /api/client-errors` (`routes/clientErrors.ts`: rate-limited, anonymous allowed, logged
  one line + indented stack).
  Confirmations: `useConfirm()` → `components/ui/ConfirmDialog.tsx`, the iOS 26 alert centred on every device (kit sizes:
  300 pt card, 48 pt capsules side by side or stacked; `danger` = red label, else the blue button); never `window.confirm`. Every window over the page shares `useModal`
  (`components/ui/useSheetLifecycle.ts`): only the one on top has the keys, the cursor goes to `initialFocus`, else to the window itself.
  Video subtitles (« Sous-titres » in `pages/player/VideoPlayer.tsx`): `services/subtitles.ts` + `GET /api/files/subtitles|subtitle`
  (files next to the video with its name — Jellyfin's `.fr.default.srt`, `.forced` — and text tracks inside it, as WebVTT,
  `offset` for a converted stream), `<track>`s drawn by the browser (iPhone full screen too); the choice per folder
  (`pages/player/subtitleChoice.ts`, localStorage). « Langue » (same panel) for several sound tracks: `play-info.audioTracks`,
  Safari's `audioTracks`, else converted with `POST /api/files/transcode?audio=N` (`-map 0:a:N`); the sound kept per device
  (`nexus-audio`: fr / vo), subtitles per folder and sound (`pickTrack(…, audioLang)`).
  Pictures on the player's bar (`pages/player/trickplay.ts`, Jellyfin's « trickplay »): `services/trickplay.ts` makes once per video
  (first opening, background, one at a time, `nice`) sheets of 10 × 10 pictures 240 px wide, one every 10 s (more for long films:
  720 at most), from the keyframes only, counted (none after the last keyframe); `GET /api/files/trickplay|trickplay/sheet`;
  `cache/trickplay/<key>`, trimmed by `cacheCleanup.ts` (60 days unopened, 2 Go). Shown above the control bar while dragging / hovering.
  Manga reader (`pages/player/MangaReaderPage.tsx`): on touch screens its own zoom (`components/media/readerZoom.ts`:
  pinch, double tap via `utils/doubleTap.ts`; vertical = the column's width, page by page = transform + pan, `PageFlip`
  `isLocked` while enlarged); the browser's page zoom is blocked there (`gesturestart`, two-finger `touchmove`).
  Terminal with a finger (`pages/terminal/touch.ts`, drawn by `TouchLayer.tsx`; xterm 6 reads only the wheel and the mouse): one finger
  scrolls (whole rows by xterm, the rest a `translate` of `.xterm-screen` in the same frame, glides land on a row; in less / vim… it turns
  the wheel), held on the scroll bar it takes it; a long press selects the word (two taps too, three the line), handles, loupe, « Copier ·
  Coller · Tout sélectionner », « ↓ » back to the end; a touch never goes further than the terminal's box (xterm 6.1 listens to them on the
  document). A single tap stays the browser's (keyboard, links). Above the iPhone's keyboard: `hooks/useAboveKeyboard.ts`. The fit addon
  counts its parent's padding as room for rows: margins on the box, never a vertical padding.

## Design: iOS 26 / macOS 26 "Liquid Glass" — always

- The whole interface follows **iOS 26 / macOS 26 Liquid Glass** (WWDC 2025). Never the
  iOS 17 (or older) look: no flat grey bars with hairlines, no small rounded rectangles for buttons.
- **Sources, in this order when they disagree:** 1) Apple's official Figma kits
  (iOS & iPadOS: file `XAPnIBWdXCxvERbkNZLRIl`, macOS: file `9Ayp4YtfSedFV74qTqnPPD`, read
  through the Figma MCP), 2) Apple's Human Interface Guidelines, 3) the Apple TV app / tv.apple.com
  and the owner's screenshots, 4) the liquid-glass-design skills, 5) general knowledge.
- **Glass is for the navigation layer only**: sidebar, tab bar, toolbars, floating buttons,
  sheets, menus, popovers, player controls. Content (posters, lists, cards, text) stays opaque.
  Never glass on glass; one or two glass surfaces per screen.
  - `.glass` (small UI), `.glass-strong` (large UI), `.glass-clear` (over images / video): the
    translucent blur + saturation, the thin bright rim (kit: `1.25px 0 0 -0.75px`), specular top light.
- **Type:** the system font (`-apple-system` → SF Pro on Apple devices, Inter elsewhere). Big
  bold titles, clear hierarchy. SF Symbols / SF Pro files are never shipped (Apple license):
  icons are Lucide, sized and weighted like SF Symbols.
- **Shapes:** very round. Buttons, segmented controls, search fields, tab bar = capsules
  (`rounded-pill`). Concentric corners (inner radius = outer radius − inset).
- Light and dark mode, Apple system colours (`src/design/tokens.css`). Only the selected / primary
  element is tinted.
- **Motion:** springs everywhere (`src/design/motion.ts`, framer-motion), 60 fps (transform /
  opacity only). Press = small scale down, spring back. Selection capsules slide (`layoutId`).
  Skeletons, never spinners, for loading content.
- **Accessibility:** `prefers-reduced-motion` (MotionConfig reducedMotion="user" + CSS),
  `prefers-reduced-transparency`, `prefers-contrast`, contrast AA for text, keyboard navigation with
  visible focus, every icon-only control has a label, 44 px touch targets.
- **Navigation stays on the left** on desktop: the floating glass sidebar (macOS 26), same
  sections as today. On iPhone: the floating glass tab bar (iOS 26). Never remove a section.
- **Always reuse the design system** (`src/design/*`, `src/components/ui/*`, `src/components/media/*`).
  Never restyle by hand what a component already does; never hard-code colours, radii or durations
  (tokens only).
- Desktop **and** iPhone must both be right.
- **After every visual change, check with Playwright:** `npm run build -w frontend` then
  `node e2e/shots.mjs [page…]` (1440 px and 390 px, dark and light) and look at the images in
  `/tmp/nexus-e2e/shots/design/`. Compare with the kit / Apple TV, fix the differences.

## Workflow

- Work on the branch the session names (a `claude/…` branch); PR to `main`, green CI, squash-merge without asking.
  **Never ask the owner** whether to commit, push, open the PR or merge: after every change, do the whole
  chain yourself (checks → commit → push → PR → watch CI → fix if red → squash-merge), then tell the owner.
  If that branch's PR was already merged, merge `main` into it before the next change (no force-push).
- `.claude/settings.json` pre-approves the usual tools (shell, GitHub, messages to the owner's other
  sessions, reminders) so the owner is not asked each time; force-push, reading `.env` and touching
  `/media/scripts` stay denied.
- Checks: `python3 -m unittest discover downloaders`, backend `npm test` (see e2e/setup.sh for the
  test database), `npm run e2e`, frontend `npx tsc --noEmit && npx eslint src --quiet && npx vitest run`.
- Never show secrets (.env). `/media/scripts` holds the owner's original scripts: never modify them.
