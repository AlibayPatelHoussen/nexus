# Changelog

All notable changes to Nexus will be documented here.

## [Unreleased]

### Added — « Remplacer » on every film of the library
- On a film's page, and on its poster (long press, right click on a computer: several films in a row without leaving the library): its file gives way to a better picture of the very same film on movix, which no longer has to be searched in *Téléchargements*
- What the file is comes first (« VF · 720p · 1,2 Go »), with what it really shows when it is too compressed for its size. A file already in 1080p only gives way to the 4K, when movix has it. The language that is missing is added to the film from there too
- A film with several versions: the one shown, or « Remplacer cette version… » in its menu
- A « user » account has it on the films it downloaded itself. A film Nexus did not recognise does not have it: nothing says which film it is

### Fixed — scan-manga's check
- Once the box is ticked, it is saved before the page is told: on a busy server, a page that asked again at once was still asked for the check

### Fixed — movix: its main source refused Nexus
- The server most series come from (VF, VO and French subtitles in one video) refuses since January 2027 the requests that say which page they come from: Nexus got nothing from it and fell back on poorer players. It is asked without that now

### Fixed — movix: films and series in 360p
- The first source that answered was taken, and it was nearly always one in 360p; another one, often in 1080p, was always refused. Every source's picture is now read, the best is downloaded, 1080p when there is, and the next one when it stops on the way
- The picture obtained is written on the finished download and in its notification: « 24 téléchargés · 1080p (20), 720p (4) »

### Fixed — Downloads: the queue opened while a download runs
- It shows at once where the download is and what it waits for (« Recherche de la meilleure image… », « Recherche de sources… »): it could stay without a word until the next step

### Added — movix: « Qualité », « Remplacer », « Toutes les saisons »
- « Télécharger » has a « Qualité » when movix has more than 1080p for the title: 1080p (by default), or 4K / 1440p. A 4K film weighs from 7 to 35 GB, and some devices only play it converted by the server
- « Remplacer » downloads again what is already there, in a better picture: the old file stays until the new one is complete, and is kept when movix has nothing better. What was seen stays seen, the language does not change. A « user » account only replaces what it downloaded itself
- A whole series in one go: « Saison › Toutes les saisons », the episodes that are missing or all of them. They were asked one season at a time
- The episodes already in the library are ticked when a series is found by a search too, whatever the site they came from

### Added — What was seen is kept when a title is deleted
- A series, an anime, a film or a manga deleted from Nexus (whole, or some episodes / chapters), or whose files are deleted, moved or replaced by hand: Nexus keeps what each account has seen of it. Once the title is there again, from any site, in any language, under any file name, « vu » / « lu », the moment reached, « Ma liste » and the ratings are back by themselves
- « Marquer comme non vu » stays what it is: nothing comes back after it
- What was deleted before this version is not recovered

### Added — Accounts in the log
- Who made, renamed or deleted an account is written in `logs/nexus.log`. Nothing else than « Supprimer le compte… » deletes one: an account past its end date stays in the list (« Expiré »)
- The backend's tests never run on an installed Nexus' database: they take `nexus_test` unless told otherwise

### Added — IPTV: which streams work
- *IPTV › Chaînes*: « Toutes / Marchent / En panne », and how many channels of the list work, are down or were never tested. A green point on a channel that works; « En panne » and why on one that does not. The home page says how many work in each country
- « Tester maintenant » (admins): the channels of the list shown (a country, a category, a search) are all asked now, with how far it is; it can be stopped. By itself Nexus goes through a new catalogue within a day, the favourites and the priority countries first
- In the player, « Flux »: each stream of the channel, whether it works, why not. A tap plays it, « Tester les flux » asks them all again
- A stream works when its pictures come, no longer when its playlist answers: many channels said available never started. What is known is kept for each stream: a channel whose streams change is not forgotten
- A stream somebody watches is known to work, those of « Mes chaînes » too

### Changed — IPTV: more channels in each country
- The free services (Pluto TV, Samsung TV Plus, Rakuten TV…) have one version per country, which was lost: their channels were in the country of the service, or in none. They are now where each stream is broadcast: 364 channels in France instead of 204, 363 in Canada instead of 128, 151 without a country instead of 2,416
- Favourites and what was watched follow the stream to the channel that now has it

### Changed — TV apps: nothing moves before « OK »
- A film, an episode: Left / Right (10 s) and ⏪ ⏩ (30 s) only choose the moment, its picture above the bar and « OK pour y aller » next to it; « OK » goes there. Back leaves it, 10 s without a key too, and the film goes on meanwhile. It went there by itself after a second. Only the ↺ of a Roku still goes back 10 s at once
- A channel: Up / Down show the channels around, like Left / Right, and « OK » changes. They went to the channel before or after at once; CH + / CH − still do (Android TV, LG / Samsung)

### Fixed — With a keyboard: the windows over a page
- Tab starts in the sheet or the alert that is open and stays there: it went on in the page behind
- Escape closes the window on top only. In an alert over a sheet (« Supprimer le compte… »), it closed both, and the page behind no longer scrolled until it was loaded again
- A sheet gives the cursor to its first field just after it opens, no longer when another one is already being filled

### Changed — A new account: no e-mail needed, a password that can be seen
- *Réglages › Utilisateurs › Ajouter un utilisateur…*: the e-mail is optional, the name and the password are enough to sign in. As many accounts as wanted can do without one
- An eye in the password field shows what is typed, like on the sign-in page (where an iPhone no longer puts a capital first while the password is shown). The same eye wherever a password is asked: a new password in *Réglages* (the current one, the new one, the confirmation), a new name, the double authentication, a deletion that needs the server's password

### Added — A password forgotten
- *Réglages › Utilisateurs › (the account) › Nouveau mot de passe…*: an admin chooses another password for a « user » account, reads it with the eye and gives it to the person, who keeps everything (progress, favourites, settings). It had to be deleted and made again. Its devices, televisions included, are signed out; its double authentication stays on

### Fixed — Signing in with an e-mail
- The address is kept as it was typed: a Gmail address lost its dots and what follows a « + » when the account was made, and then no longer opened it. Capitals no longer matter

### Fixed — IPTV: a converted channel could keep its sound without its picture
- A channel converted by the server (interlaced, MPEG-2…) was said ready with two pieces of video of 2 s: a player that asks for the next one before it is made gave the picture up. Three are waited for now, which a live stream must always hold

### Fixed — Nexus started again by itself (memory)
- pm2 starts Nexus again above 500 MB, which cuts the films being watched. Each comics album opened (`.cbz`, 200 MB and more) stayed whole in memory, three of them at once: only the page asked for is read now, whatever the size of the album
- The memory used to convert pictures goes back to the system at once, and Node knows how much it has (`ecosystem.config.cjs`); the TV catalogue and the guide are read one channel at a time. The same evening (four albums, one kept offline, pictures for the televisions, the TV catalogue twice) holds in 270 MB instead of 1,071
- A film no longer waits for the pictures of a page opened for the first time: they are converted two at a time instead of all at once
- Close to the limit, the log says what fills the memory

### Added — Nexus on television: LG and Samsung (`app-tv/web/`)
- The same screens as on Roku and Android TV, on an LG (2016 and after) or a Samsung (2018 and after): films, séries, animes, YouTube, « Ma liste », the search and the IPTV, with the remote control or LG's pointer
- *Réglages › Télévision › Installer l'app sur une télévision… › LG/Samsung TV*: « Media Station X », a free app of their stores, where the address of Nexus is typed once; it then opens Nexus at each start. The television's own browser does too
- Nothing to update on the television: it is always the version of the server
- Films in MKV, 4K HEVC and Dolby sound are sent as they are, the rest converted; the language asked too when the television cannot choose it in the file

### Changed — TV apps: the search field says what the account can look for
- « Film, série, chaîne… », « Film, série, anime… » for an account without the IPTV, « Nom de la chaîne… » for one that only has the IPTV (it was the first one for everybody)

### Fixed — Terminal and Jarvis under « Le serveur n'est pas à jour »
- The banner no longer pushes the end of these two pages, as tall as the screen, under the tab bar of the phone

### Security — npm packages
- ws, glob, minimatch and js-yaml in the versions that fix what was found in them since: `npm audit` at 0

### Added — Nexus on television: Google TV and Android TV (`app-tv/android/`)
- The same app as on Roku, from Android 7: the same screens prepared by Nexus, videos with Google's player (each file as it is when the television has the chip for it, the Dolby / DTS sound straight to a sound bar), search by voice where the television listens
- *Réglages › Télévision › Installer l'app sur une télévision… › Android TV*: a short address to type on the television (« Downloader »), good for an hour; new versions with « Mettre à jour » on the television
- GitHub builds and tries the app (on a virtual Android TV); each Nexus writes its address in it and signs it with its own key

### Added — Nexus on television: the Roku app (`app-tv/`)
- Films, séries, animes, YouTube, « Ma liste », the search and the IPTV with a remote control, dark or light; a video goes on where the phone left it, with the account's language and subtitles; pictures while jumping, next episode, zapping
- *Réglages › Télévision › Installer l'app sur une télévision… › Roku*: Nexus finds the Rokus of the network, shows what to do on the television, sends the app, then asks for its code. New versions: « Mettre à jour » on the television. By hand too (a .zip)
- A television signs in by a code or a QR code, accepted on the phone: which one it is, then « Connecter » or « Refuser »; « Déconnecter » later. It opens the media and the IPTV of its account, nothing else, an admin's too
- At home it speaks to the server directly, elsewhere by the internet, without anything to set
- Videos are played as they are when the television reads them, else converted; `/api/tv` prepares the screens: a new shelf comes with Nexus, not with a new app
- A sound track in a language Nexus did not know by name is now called by it (« Islandais », no longer « Piste 2 »)

### Fixed — scan-manga: the check asked again just after it was passed
- The chapters of the download that waited are read in the very window the check was passed in: one tap for them all (Cloudflare refuses the same session in a Chrome opened again)

### Changed — Updates: a file changed on the server no longer blocks them
- It is copied to `logs/local-changes/<date>/`, then the update goes on; the admins get a notification, and one when an update could not be installed (tests red, version that does not start, three failures)

### Added — scan-manga: Cloudflare's check passed from the phone
- When Cloudflare wants a person, scan-manga's downloads wait (no more failures) and the admins get a notification; « Vérifier » in Téléchargements shows the server's Chrome, their tap ticks the box, the chapters go on

### Changed — scan-manga: sturdier
- A profile left locked by a killed run is freed; Chrome does without shared memory where there is little; the session got with a chapter is kept even when the chapter fails; pages named 001, 002…

### Fixed — Manga reader: black lines across a webtoon
- No space any more between the pages in vertical reading

### Fixed — scan-manga: Cloudflare's box came back after each tick
- Chrome says what it is, a computer's, and the script reads www.scan-manga.com: shown as a phone, the owner's tick was refused
- A chapter's pages are read in the site's own reader, which gives them no address; a page that does not come fails the chapter

### Fixed — scan-manga: Chrome did not start on the server
- It gets 25 s to start (3 before, too short while every site is searched), does without its sandbox only where the system refuses it (Ubuntu 24.04), Ubuntu's snap is left aside, and the error says what Chrome said

### Fixed — iPhone: the keyboard's « Rechercher » key in Téléchargements
- The keyboard closes once the search is sent, no longer before: the key could do nothing

### Added — scan-manga.com in the searches
- `downloaders/scanmanga.py`: search, chapters and latest additions of m.scan-manga.com, chapters saved as .cbz in the manga's folder; Chrome (nodriver) opens the session, curl_cffi reads with it
- Téléchargements, « Télécharger » on a manga of the library and Jarvis ask it, next to anime-sama (migration 032); no automatic downloads from it yet
- Its chapters may ask for a person's check (Cloudflare), ticked once by the owner: `downloaders/README.md`

### Added — An update that fails goes back to the version in place
- `deploy.sh` keeps the version in place aside: packages, build or migration that fail leave Nexus as it was, not even restarted; a new version that does not answer is replaced by the previous one, started again
- The automatic deployment really tries again after a failure (the code had already changed: it believed there was nothing to do), three times; a version that does not start is not tried again, the next one is deployed
- Dependabot proposes versions a week old at least (security fixes at once)
- README, CONTRIBUTING and docs/DEPLOYMENT.md say what is true today (Node.js 22.19+, own player, the server deploys itself); LICENSE file (MIT)

### Added — Double authentication
- Réglages › Double authentification, for each account that wants it: after the password, Nexus asks for the 6-digit code of an authenticator app (the iPhone's Passwords, Google Authenticator, 1Password…). Set up with a QR code, a button that opens the app on the phone itself, or the key to copy; the other devices are signed out
- The sign-in page asks for the code once the password is right; the phone fills it in by itself, and it is sent at the sixth digit
- Eight recovery codes, shown once (copy, save): each one replaces the app's code once. Phone and codes both lost: an admin switches it off on the account's sheet (Réglages › Utilisateurs), or `bash scripts/two-factor-off.sh <name>` on the server for any account, administrators too
- A code serves once; after 5 wrong ones no more is taken for 15 minutes (recovery codes always are). The sign-in journal says when a right password came without its code, or with a wrong one: someone has this password

### Fixed — The library survives a disk that is not there
- With the media disk absent (unplugged, not mounted after a restart), a scan — the one a library page starts by itself included — took every title off Nexus, with everyone's progress, favourites and ratings. Now a title goes only when the system says its file does not exist, and none goes when the library's folder is missing or empty, or when half of it (or 50 titles) goes at once: everything is there again with the disk
- « Analyser » says what it could not do (folder missing, titles kept, folders or files that cannot be read); « Nettoyer la bibliothèque » first tells how many titles would go, and that the disk looks unplugged when it does
- One folder of films that cannot be read no longer stops the scan of the others (it answered « success » all the same)
- Deleting « Labo_Serie » no longer forgets the episodes, progress and downloads of « Labo Serie » (`_` and `%` in a folder's name were read as « any character »)

### Fixed — One file no longer stops the server
- A film that cannot be read (rights, bad sectors), a conversion's temporary disk that is full, a file removed while it is sent: the player says so, Nexus goes on — each of them stopped the whole server
- A film left before its end is closed at once: every interrupted reading kept its file open, and a deleted film gave its room back only at the next restart
- The player says « fichier introuvable : le disque est-il bien branché ? » instead of trying a file that is not there; a malformed id in an address is a 400, not a 500; the cause of an error is written in the logs

### Fixed — Films and series recognised by their names
- « X-Men (2000) » was looked up as « Men », « Spider-Man » as « Man », « 1917 » and « 2012 » as nothing, « Blade Runner 2049 (2017) » as « Blade Runner » in 2049, « Mr. Nobody » as « Mr », « The French Dispatch » as « The », « Dune - Deuxième partie » as « Deuxième partie ». A name is now read every way it can be, and the title called exactly that wins (`utils/titleGuesses.ts`)
- The films, series and animes already taken for another one are looked up again once, at the next scan, and put right when the right title is found (its picture, synopsis, rating and episodes with it); « [tmdbid-N] » written by hand in a folder's or file's name always decides
- Those Nexus had already renamed for Jellyfin after the wrong title (« X-Men » as « Men (2022) [tmdbid-…] ») too: their first name is read again, then their files take the right one (Réglages › Noms pour Jellyfin › « Annuler » still undoes it)

### Security
- IPTV: the address of a channel — with the name and password of a subscription in it — was in the playlist given to the player, and in the logs. The relay's addresses are encrypted now, and the logs hold neither them nor access tokens
- « user » accounts read the library's folders only (they could read everything under `/media`, scripts included); full scans and the clean-up of the library are for admins
- The current password asked again in the settings: 10 wrong ones at most per account in 15 minutes
- `setup-server.sh`: installs before creating the admin account (it stopped there), whose password is drawn at random and shown once (« ChangeMe123! » before); the settings file is readable by its owner only; no more limit of 100 requests that a normal use reached

### Fixed — Also
- IMDb ratings: a connection cut during the daily file no longer blocks this update until the next restart
- Mangas « Hors ligne »: a chapter is marked as on the device only when all its pages are; without room left it says so and stops; pages the phone took back are downloaded again

### Changed — One manga, one folder, and its chapters recognised
- A manga the library already has gets its new chapters in its own folder, whatever that folder is called (put there by hand, named otherwise than on anime-sama), from everywhere: its page's « Télécharger », Téléchargements, an automatic download, Jarvis. anisama.py always made a folder of anime-sama's name, so the same manga could show twice — as for series and animes before
- « Télécharger » on a manga: the chapters already in the library show as downloaded, whoever put them there (`.pdf`, `.cbz`, `.zip`, a folder of pages) — in the edition chosen (« VF », « VF Noir et blanc ») when the site has several; a download leaves them out instead of making a second file
- iPhone: in « Télécharger », the names of the sites fit in the « Site » bar (four sites for an anime went out of it)

### Changed — iPhone: the tab bar goes away with the keyboard
- While the keyboard is up (Jarvis' message, a search, any text field), the tab bar is gone and comes back whole once it is down: on Jarvis it stayed, shrunk to its small capsule, floating between the message field and the keyboard (iOS scrolled the page to the field)
- Jarvis' message field sits right above the keyboard (no room kept for the tab bar meanwhile)
- The keyboard's « Rechercher » key closes the keyboard once the search is sent (as on iOS): the results show whole and the tab bar comes back

### Changed — One show, one folder, whatever the site
- A series or an anime the library already has gets its new episodes in its own folder, from every site (movix, OxTorrent, Torrent911, anime-sama) and from everywhere (Téléchargements, a library title's « Télécharger », an automatic download, Jarvis): each site named its folders its own way, so the same show from two sites could make a second folder, a second title — an anime found on movix or among a torrent site's « Séries » even went to the series library
- Nexus finds the show before the download starts: the same TMDB series (movix's id, a torrent card's TMDB id), else the only show of that name (a show of that name known as another TMDB series is another one), in the series or the animes library; the script is told its folder. A show the library does not have yet: its folder is made, as before
- The scripts still find a folder already there on their own when Nexus did not name one (the same TMDB id in its `.nexus.json`, the same name in any spelling)

### Fixed — anime-sama: a downloaded episode joins its anime (no second « One Piece »)
- anime-sama's episodes went to a folder named after the site's title, whatever the library already had: an anime already there under another name (renamed for Jellyfin « One Piece (1999) [tmdbid-37854] », a torrent's name) got a second folder, so the library showed it twice (episode 4 alone in a second « One Piece »)
- anisama.py now saves into the anime's folder already there: from a library title's « Télécharger », its very folder (`--folder`); else the folder anime-sama's downloads of this work went to (kept in its `.nexus.json`), else the one named after it (any spelling, Jellyfin's or a torrent's name; several: the renamed / fullest one), else the only one named like another of its names. It never moves another folder's files (the title there would lose its progress)
- After a download, the renames for Jellyfin take along the other titles of the same show (same TMDB series, another folder): they join under one name with their episodes, progress, « vu » and favourites; the old folder goes, what its `.nexus.json` said goes with the episodes (left alone, the scan showed it as an empty title). A duplicate already there joins at the next download of the show, or at once with Réglages › Bibliothèque › Noms pour Jellyfin › « Renommer »
- The same episode asked from the library or from Téléchargements is one download (« Déjà téléchargé ou en file »), whatever folder it goes to

### Fixed — anime-sama: episodes download again
- anime-sama no longer gives a season's episodes in an `episodes.js` file: they are in the season's page, each one as « lien:<id> », with a token for the page; its own player asks the video's address when the episode is watched. anisama.py looked for the file that is gone: every season came out empty (« introuvable sur anime-sama », nothing to download)
- anisama.py reads the lists in the season page (one request per season instead of up to five), picks the player by its host as before, and asks each episode's address only when downloading it, like the site's player (`/api/lien.php` with the page's token; a token more than a day old: the page again); the old `episodes.js` stays as a fallback
- Checked on the site: One Piece shows its 47 seasons / languages again (Saison 1 VOSTFR: 61 episodes), and a link gives the player's address (ansembed.net), which the download already knew

### Fixed — anime-sama moved to anime-sama.tv
- anime-sama left anime-sama.to for anime-sama.tv on 13 December 2026: .to sends every page to a « transfert » page that answers but holds nothing, so anisama.py took .to for working and every search / download ended « introuvable sur anime-sama »
- anisama.py now takes a domain only when its catalogue is really there (not sent to another site or to its transfer page), finds the new address where the old one sends (its links, and the address its page's script names), and asks every page on the address found (no more anime-sama.to written in the code: seasons, episodes, the catalogue, the home page's latest episodes)

### Added — Animes: their episodes' pictures, titles and synopsis
- An anime's episodes get their picture, title, synopsis, air date and length from its TMDB series, like a series' (they only had a placeholder): at each scan, and at once when the background enrichment finds its TMDB series; an anime film has none
- Episodes numbered from the very first one in a single folder (« One Piece - 75 », an anime-sama « Saison 1 » holding two TMDB seasons): past TMDB's first season, the next seasons follow on
- Quick scans (a library page opened, files changed) only ask TMDB for the seasons still missing a title or a picture, series included: fewer calls, a full scan (« Analyser ») takes everything again
- « Reprendre » for animes (the detail page's button « Reprendre · S1 É2 », the Animes page's shelf, the player opening on the episode in progress) checked by a test

### Changed — Jarvis downloads from a title
- « Télécharge l'épisode 2 de One Piece »: Jarvis gives Nexus the title and the episodes as said (`nexus_telecharger` with `titre`), and Nexus does the rest — no more search / details / download steps a small model mixed up, no more made-up ids
- The title: the library first (a series, an anime or a manga there by that name → the site its files came from, the job goes next to its files, the episodes already there are left out), else the download sites of what was asked (episodes → animes / series, chapters → mangas, else films first): the same name, anime-sama before movix for an anime, the latest year; the other works by that name are told with the answer (« ONE PIECE (série, 2023, movix) »), to ask again with `type` / `annee`
- The season holding the episode asked (« épisode 63 » → the season that has it), VOSTFR by default for an anime; no episodes / chapters said: Jarvis asks which instead of taking everything; « tout » without a season: the first one, and the others are named
- Jarvis' prompt takes Nexus' own rules for its tools (`guide` in the manifest)

### Fixed — Aperçu: the network as it is
- iPhone: « Réseau » showed only what the server receives, under a name that read like all its traffic; it shows both now, ↓ received and ↑ sent (a film watched from Nexus, a backup going to Drive: that is ↑)
- The rate counts the bytes between two readings of the server, timed by the server: a sample arriving late (the network, a tab waking up) no longer makes a peak or a hollow
- The bytes counted are the server's network cards' (wired + Wi-Fi), whatever they go through (a VPN, a bridge, Docker); without a card of its own, the interface of the default route as before. Checked: 28,13 Mo counted for a 27,88 Mo download (TLS on top)

### Changed — Housekeeping
- Stopping Nexus (a restart, a deploy) waits for the download scripts to stop (5 s at most) before closing: no job left marked as running
- An unused component (ActionSheet) is gone; a context menu's title has its proper size on iPhone; no more lint warnings in the backend, fewer in the interface

### Changed — Rounded corners from the design tokens
- 61 corners written by hand now use the design's tokens where the value is the same (menus 26 px and their selected item 18 px, controls 8 px, small thumbnails and buttons 6 px, badges 4 px, cards 14 px): nothing changes on screen, one place to change them all

### Changed — The logs no longer fill the disk
- The server's logs (`/opt/nexus/logs`: the backend's output and errors, the automatic deploys) start a new file every day (sooner past 50 MB), keep 7 days, compressed (logrotate, set by the deploy; without sudo, the deploy says the one command to run)
- The backend's output in those files is plain text (no more colour codes)

### Changed — The caches empty themselves
- The artwork kept on the server (posters, backgrounds, logos, results' covers) no longer only grows: once a day, an image no title, download, follow or channel shows any more (a title deleted, a poster replaced, a search's results) goes after 14 days without being looked at; above 2 Go, the least recently looked at go first, those still shown last
- Mangas' pages converted for the reader: a chapter gone from the library loses its pages at once, a page not read for a month goes, 2 Go at most
- `IMAGE_CACHE_UNUSED_DAYS`, `IMAGE_CACHE_MAX_MB`, `PAGE_CACHE_UNUSED_DAYS`, `PAGE_CACHE_MAX_MB` to change them; `CACHE_CLEANUP=off` to switch it off

### Added — Réglages: how many downloads at once
- Réglages › Bibliothèque › « Téléchargements simultanés » (admins): from 1 to 8 (2 by default). More: the downloads waiting start at once; fewer: those running finish, the next ones wait. Kept on the server (`DOWNLOADS_PARALLEL` is only the default now)

### Changed — Skeletons instead of spinning wheels
- Téléchargements: while the other sites still search, the places of their results breathe at the end of the list / the grid (no more wheel next to « Recherche dans … »)
- Fichiers: a text file opening shows lines that breathe; a page of the app whose code is still coming shows its title and rows; the automatic downloads' line while the title is looked up; a manga page still loading in the reader breathes in its place
- The wheels left are those of a video buffering and of a button working

### Added — An error screen instead of a white page
- A page that crashes shows « Cette page a rencontré un problème » with « Réessayer » and « Recharger », in its place in the app: the sidebar / tab bar stay, the other pages open normally
- After an update of Nexus, a page whose code changed reloads by itself (once) instead of staying blank; « Nexus a été mis à jour » if it still cannot
- These errors, and those nothing caught, go to the server's log (« Interface error … » with the account, the page and the version), before signing in too

### Changed — Nexus opens faster after an update
- The libraries every page needs (React, the animations, the network) are in files of their own, kept by the browser from one version of Nexus to the next: after an update, only Nexus's own code is downloaded again (120 kB instead of 711 kB), and the files load side by side

### Added — Libraries kept up to date by themselves
- Files copied, moved or deleted by hand in a media folder (Fichiers, SFTP, another disk…) show in Films / Séries / Animes / Scans / YouTube by themselves, without « Analyser » nor opening the page: Nexus watches the folders and scans the library a minute after the last change (a copy still going on is waited for)
- A library folder found empty all at once (a disk not mounted) is left alone: its titles are not forgotten

### Changed — Search: accents, case and typos aside
- « pokemon » finds « Pokémon », « spiderman » « Spider-Man », « oeuvre » « Œuvre », « ete » « L'Été… »: accents, capitals, hyphens, apostrophes and spaces no longer count, in Films / Séries / Animes / Scans, in the IPTV channels, in Fichiers, in the command palette and for Jarvis
- A typo still finds the title (« interstelar », « pokemn », « harry poter »), after the titles that contain the search as typed; a number or a short word has to be there as typed (« Saison 2 » does not find « Saison 3 », « Fast 7 » not « Fast 8 »), and every word typed has to be in the title

### Changed — Confirmations: the iOS 26 alert, in the middle of the screen
- « Supprimer le compte ? », « Supprimer « … » ? » and every other confirmation open as a glass card in the middle of the screen, on iPhone (no longer the sheet from the bottom) and on a computer (no longer from the top): the title and the message on the left, the buttons as capsules inside the card
- The colours stay: a deletion's button reads red, another action's button is blue, « Annuler » grey; side by side when the two fit, else one above the other with « Annuler » at the bottom
- A « ? » or « » » no longer starts a line alone in their title

### Added — Comics: comics-tracker in Téléchargements and in Scans
- comics-tracker.net is searched with the other sites: one card per series' albums (« Bone (1995) · 9 tomes »), per kiosk magazine, per scantrad series (« Absolute Batman (Scantrad) · 19 numéros en ligne ») and per one-shot. Its sheet lists the albums by name (« Tome 1 · La Forêt sans retour · 138 pages »), already downloaded ones ticked
- Downloaded into Scans as `.cbz` (one per album or issue), with their cover; a « Comics » pill and shelf in Scans, « 9 tomes » / « 19 numéros » on their page, their albums named « Tome 1 », « Numéro 7 »
- The same as anime-sama's scans: « Télécharger » on a comic's page opens comics-tracker on that title (the next albums, those already there ticked; « Site » switches to anime-sama), the automatic downloads follow it, and a followed scantrad series is checked every 10 minutes for its new issue online
- Synopsis and genres without any key: the synopsis in French from Google Books (by the albums' ISBN), the genres from the Grand Comics Database (comics.org: the French album by its barcode, else the original series' first issue). Looked up in the background, once per title (the GCD allows 30 requests an hour: a few titles an hour); `GCD_API_TOKEN` (a GCD account's token) and `GOOGLE_BOOKS_API_KEY` are optional, for more

### Changed — Scans: every cover fills the book
- In Scans, on a title's page and in the lists, a cover of another size than the book's fills its whole front (cropped at the edges) instead of leaving bands around it

### Changed — « Manga » is now « Scans »
- The tab (iPhone), the sidebar and the page are called « Scans » (mangas, manhwas, webtoons); « Ma liste » and the storage say « Scans » too. A title's own kind (« Manga », « Webtoon ») is unchanged
- Its ↓ button opens Téléchargements again, the search over every site, as before
- A Japanese manga has its « Manga » pill on its cover and its page, like « Manhwa » / « Manhua » (when MangaDex or AniList tell its origin)

### Fixed — iPhone: the search button of a library sometimes missing
- After switching tabs, the magnifying glass of Films / Séries / Animes / Scans could stay invisible (and not answer) until another button was touched: each tab keeps its page alive, and two pages had the same animated button, of which one was hidden. Each tab now has its own

### Changed — Téléchargements: the search is not kept
- Emptying the search field (« × » or deleting the text) clears the results
- Leaving the page (or, on iPhone, showing another tab) and coming back starts with an empty search. Between « Rechercher » and « File d'attente » it stays

### Changed — « Télécharger » on a series or an anime: every site, and what the library has
- The button on a series' or an anime's page opened movix (series) or anime-sama (animes) whatever site the episodes came from: it now opens the site they came from (OxTorrent, Torrent911, movix, anime-sama — the latest download of the title, else what its folder says), and « Site » at the top of the sheet changes it. The title is found there by its TMDB id (movix, torrent cards), else by its name — never another title that merely came first
- The episodes already in the library show as downloaded on every site: same season, same number, in their language (VF, VOSTFR, both for MULTi; a file whose name tells no language counts for both). On OxTorrent / Torrent911 they read « Déjà dans la bibliothèque » and « Tout sélectionner » leaves them out
- The sheet opens on the season that comes next: the one of the episode after the last one the library has
- Animes: OxTorrent, Torrent911 and movix too (an anime may be there and not on anime-sama). The new episodes go next to the title, in its folder: an anime found on movix or among a torrent site's series lands with the anime, not in the series library, and a torrent's anime joins the folder anime-sama made

### Added — Torrent911: a new source in Téléchargements
- Torrent911 (www.torrent911.app) is searched with the other sites: one card per film and per series, its versions inside (720p, 1080p, MULTI, VOSTFR…), the same sheet as OxTorrent's (« Recommandé », preferred quality for the episodes), downloaded whole with aria2 into the library
- Its result list gives neither the size nor the seeds: Nexus reads the page of each torrent that matches the search (a few at a time, about 3 seconds), and takes the quality and the language from the exact release name (« MULTi » where the list says « TRUEFRENCH »)
- The same film (or episode) on OxTorrent and on Torrent911 is one: already downloaded from one site, the other says « Déjà téléchargé en 1080p MULTI » and offers « Remplacer »
- Jarvis searches Torrent911 too

### Fixed — OxTorrent: searches found nothing
- OxTorrent's portal now sends to Torrent911, another site whose pages Nexus does not read: Nexus followed it and every search ended with « aucun résultat ». The site the portal gives is now used only if it is OxTorrent; otherwise Nexus goes to www.oxtorrent.co, as when the portal's site refuses the server. An address kept by the server before this check is checked again at the next search
- A results page Nexus can no longer read (torrents on it, but no results table) now says so under the search (« OxTorrent inaccessible : … sa page de résultats a changé ») instead of « aucun résultat »

### Added — movix: a notification when it goes down or moves, like the films site
- movix.py follows movix when it changes address: a redirect to its new domain, else the address movix's official page gives (movix.online, « Nos URLs » on the site) — never one of the clones that page lists, nor a blocked domain. The address that works and its API's (read in the site's own script) are kept for the next runs
- The admins get a notification once per change: « movix en panne », then « movix : nouvelle adresse » (found by itself, nothing to do) or « movix : à toi de jouer » (to paste in Réglages › Bibliothèque › movix), and « movix : ça remarche ». movix answering but its API refusing Nexus: « movix en panne » too
- Checked after every movix search or download, and every 6 hours (the site, then one call to its API through its page)
- Réglages › Bibliothèque: a « movix » row beside « Site de films » (its address, how it was found, « Changer… » to paste a new link)

### Changed — movix: new address movix.ninja
- movix moved from movix.college to movix.ninja: movix.py opens its pages there (its API calls, movix's own player for the VF, the VOSTFR from Vodix's stream) and sends that address to the players. The address is in one place now (`MOVIX_SITE`)

### Fixed — Subtitles: the browser's own pick no longer replaces the player's
- As the subtitles arrived, Chromium sometimes turned on by itself the track in the device's language (« Anglais » on an English-speaking computer) next to the one the player chose (« Français » for a VOSTFR): the player took it for the viewer's choice and kept it for the whole folder. Such a track now goes off again; only a choice made in the player's menu, or in the iPhone's full-screen player, changes the subtitles and is kept

### Fixed — Coexister: the title twice in « À la une » on iPhone
- TMDB has no poster without text for Coexister (2017): on iPhone « À la une » shows its poster, whose title was drawn a second time by the logo over it. For this film the logo is no longer drawn there (its place is kept: the poster's own title sits where it was); the desktop banner (textless picture) and the film's page keep the logo

### Added — Series and animes in VF and in VOSTFR: one episode, two versions
- A series downloaded in both languages (movix: « VF/Saison_1 » beside « VOSTFR/Saison_1 »; anime-sama: « Saison1 — VF » beside « Saison1 — VOSTFR ») no longer shows each episode twice: the same season and number is one episode, its VF and its VOSTFR are its versions (also after the Jellyfin names: « Titre S01E01 - VF » / « - VOSTFR »)
- « Version » beside the play button of the series chooses the language for the whole series: « VF » / « VOSTFR » with how many episodes each one has. Kept for that series on the device, else the sound this device listens to (« Langue »); an episode without that language plays in the other one
- In the player, « Langue et sous-titres » lists the episode's versions: another one plays from the same moment, and the next episodes follow in that language. The VOSTFR shows its French subtitles by itself (a video with one sound that is not French)
- A long press on an episode: « Lire en VF » / « Lire en VOSTFR »; its line says « VF, VOSTFR »
- Progress, « Vu » and « Reprendre » belong to the episode, whichever version is watched (episodes watched in both before: the most recent progress is kept). The VF of an episode deleted: the VOSTFR becomes the episode, « Vu » kept
- Grouped at each scan of a series, and when Nexus starts (series already there in both languages become one at once)

### Added — One film, several versions (« Version »)
- The same film downloaded twice — the VF from OxTorrent and the VOSTFR from movix, a 4K and a 1080p… — is now one title in Nexus, like Jellyfin's versions: one card (in the library, « À la une », « Ajouts récents », search), one page, with « Version » beside the play button: « VF · 1080p », « VOSTFR · 720p », « MULTi · 4K » (the languages from the sound tracks — French and another one = MULTi, the original with French subtitles = VOSTFR —, else from the download or the name; the picture's size), the duration and size of each under it
- The version chosen is kept for that film on the device; else the one with the sound this device listens to (« Langue »: French, or the original; MULTi has both), the best picture first
- In the player, « Langue et sous-titres » lists the versions first: another one plays from the same moment
- Progress, « Reprendre » and « Ma liste » belong to the film, whichever version is watched (a film already watched in both: the most recent progress is kept)
- « Versions » on the film's page lists them (tap: the one to play). Admins delete one with a long press (right click on a computer): « Supprimer cette version… » deletes its file and subtitles, the film stays with the others — the film's first file deleted, the next one takes over with the progress. « Supprimer de la bibliothèque » deletes the film with all its versions (their folder when it held only them)
- Films are grouped by their TMDB id after each scan of the films, and when Nexus starts (films already there twice become one at once). The scanner also reads every video of a film's folder (Jellyfin's « Titre (Année) - VF.mkv » beside « Titre (Année) - 4K.mkv »; samples and trailers aside) and the TMDB id of « Titre (Année) [tmdbid-N] » folders, and keeps the TMDB id given by a download when TMDB cannot be asked

### Added — One film for both languages: « Langue » in the player
- Asking for a film in VF when its VOSTFR is there (or the other way round) no longer makes a second film in the library: the language asked joins the file there, like a « MULTi » release — the French sound, the original sound and the French subtitles in one film, its progress and favourites kept
- When the file there came from movix's own source (Vodix: the VOSTFR it gives since last week, or the VF of movix's own player), only the sound missing is downloaded (a few hundred MB, a few minutes) and put in the file. Otherwise the film is taken again from Vodix with both sounds and replaces the one there (same name, same film in Nexus; an .mkv from OxTorrent stays an .mkv). Without Vodix for that film, it is downloaded apart as before; without the room on the disk, Nexus says so
- A new VOSTFR from Vodix keeps the French sound too (the VF asked later is already there); its French subtitles are then « Film.fr.srt »: shown with the original sound only
- The player has a « Langue » menu (with « Sous-titres », behind the same button) for a video with several sound tracks: Français / Anglais…, 5.1 or stéréo. Safari changes the sound at once; other browsers play the film converted with the sound chosen (from where it was). The sound chosen is kept for the next films, and the subtitles follow it: none in French (forced ones only), French ones with the original sound — each kept apart per sound
- The details of a film say « déjà téléchargé » for the languages its file really has (its sound tracks, else its folder / name / the language asked); the Jellyfin names leave « - VF » / « - VOSTFR » out of a film with both sounds
- A film already there twice (VF and VOSTFR files) is one film with two versions (« Version », above); to have one file, delete a version and ask for that language again: it then joins the other

### Added — movix: VOSTFR from the VO with French subtitles
- Most films no longer have a VOSTFR player on movix (The Dark Knight, Matrix…): the site now plays them in VO with French subtitles over the picture, and the download said « Pas disponible en VOSTFR sur movix (seulement VF) »
- A VOSTFR download now takes, when no VOSTFR player works, movix's own source (Vodix « MULTi »: the French and the original sound side by side, as on the site): the film is kept with its original sound only, and its French subtitles go in a file next to it (« Film.fr.default.srt »), shown by themselves in Nexus' player (« Sous-titres ») and in Jellyfin. Subtitles from Vodix (as text), else from the service movix uses for its VO players; without French subtitles nothing is downloaded (« VO sur movix, mais sans sous-titres français »)
- The same for an episode whose VOSTFR players fail. A film says VOSTFR available when Vodix has it

### Added — Subtitles in the player
- A « Sous-titres » button in the player (next to AirPlay), when a video has subtitles: the files next to it with its name (« Film.fr.srt », Jellyfin's « Film.fr.default.srt », « .forced »…: .srt, .vtt, .ass) and the text tracks inside it (MKV / MP4 releases, kept by the conversion to MP4), until now never shown. The menu lists them by language (« Français », « Anglais (forcés) »), « Désactivés » first
- Shown by themselves when the file asks for it (« .default », forced tracks, the default track of a film whose sound is not French); the choice is kept for the folder (the next episode of the season opens the same way). C key: on / off
- Drawn by the browser: also in the iPhone's full-screen player (its own subtitles menu) and in Picture in Picture; they move above the controls while these show; a converted video (MKV, HEVC…) keeps them in time, also after a seek far away
- French .srt files written in Windows-1252 (accents) are read right

### Fixed — movix downloaded the VF when VOSTFR was chosen
- When the VOSTFR players of an episode or a film did not work, movix went on with any other source — the first one purstream gave, every link of the film, movix's own player —, in practice the VF, and saved it as the VOSTFR
- It now downloads the language chosen or nothing: only the sources of that language (a source that does not say its language counts as VF), and « Aucune source en VOSTFR n'a fonctionné » when none works. An episode or a film already saved in VF under « VOSTFR » counts as downloaded: delete it to download it again
- Why the VOSTFR players never worked: since December 2026 movix's API (now at api.movix.ninja) answers scripts with a Cloudflare 403 page, so the lists of players by language came back empty. movix.py now makes its API calls from a movix.college page in the browser it already uses for the players, the same requests as the site's; films also read swiftflow and cpasmal, which list their players in VF and VOSTFR

### Fixed — OxTorrent works again, through oxtorrent.co
- The address OxTorrent's portal gives (oxtorrent8.cc) refuses the server (Cloudflare's « humain » check), so OxTorrent found nothing. When that happens, Nexus now uses www.oxtorrent.co, the same site without the check, and keeps it for a day before asking the portal again
- oxtorrent.co's pages are read too: result rows without names on their cells (the category comes from the icon), torrent pages at `/torrent/<n°>/<nom>` (their id in Nexus keeps the name, the page does not open without it), download by magnet, the release name from the page's title
- Its next result pages (`/recherche/<q>/page/2`, 60 rows each) are read too, up to 4 pages, so a series shows all its episodes
- A series is one card again when its releases give different years (« Georgie.and.Mandys.First.Marriage.2024.S01 », « ….2025.S02 », none): before, one card per year. Years more than 10 apart stay apart (a remake: Shōgun 1980 / 2024)

### Fixed — OxTorrent says why it finds nothing
- OxTorrent (oxtorrent8.cc) now asks every visitor for Cloudflare's « humain » check, which the server cannot pass: the search said nothing and showed no OxTorrent result. It now says « OxTorrent inaccessible : … demande maintenant une vérification « humain » (protection Cloudflare) » under the search — or the site's answer when it is down —, and the same in the details and downloads

### Fixed — A download stuck « en cours » for hours
- When a video host stopped answering in the middle of a film or an episode, ffmpeg waited for it forever, and a pause, a cancel or a restart of Nexus did not stop it (it stops on that signal only at its next piece of video). Its script ended, but ffmpeg still held the script's output: Nexus kept the download « en cours » and its place in the queue, the next ones never started. Seen on the server: an ffmpeg alone for 4 hours
- ffmpeg now gives up after a minute without an answer, and a film cut short that way fails (it can be tried again) instead of counting as downloaded; a pause or a cancel stops everything the script started; a job ends when its script does, whatever it left behind is stopped

### Fixed — Films site: titles instead of numbers
- The films site changed its pages (zagziv.com): the search listed the films as numbers (42440880…) without a year. The title is now read from the link next to the poster, the year from the card; the older pages still read the same
- The film downloaded is named after the title chosen in the search when the film's page does not give it (the queue showed « zagziv »)

### Fixed — « Ouvrir » on a finished download
- A film or a series downloaded then renamed for Jellyfin (automatic, on by default) said « Ce téléchargement n’est pas encore dans la bibliothèque » while it was there and playable: « Ouvrir » looked for the files where the download had written them. It now follows the renames to the episode (or, if the episode is gone since, to the title)

### Changed — The server on Node.js 26: undici 8 and Node 26 types
- The server now runs Node.js 26: undici (which relays the IPTV through its VPN) moves to 8 and the Node.js types to 26; Nexus needs Node.js 22.19 or newer
- The IPTV through the VPN works as before: undici 8 sends `http://` streams to the proxy as plain requests, Nexus asks it for a tunnel (`proxyTunnel`), as wireproxy expects

### Fixed — A server restart no longer signs you out
- While the server was off or starting again (a reboot, an update), Cloudflare answered in its place (502), or the server was not quite up (500): the app took that answer for « session refused », signed the device out and even closed the session on the server — you had to sign in again. Now only Nexus itself refusing the session (signed out from Réglages, new password, account expired) signs out; otherwise the device stays signed in and asks again once the server is back

### Fixed — The Node.js upgrade keeps going when Nexus restarts
- `node-upgrade.sh` restarts Nexus (pm2), and with it the Terminal it was started from, which stopped the upgrade halfway. It now runs as a service of its own (`nexus-node-upgrade`): the Terminal only follows it, and can be closed. Started again, it does what is left (Node.js already installed: pm2 and the rebuild). It also waits for an automatic deployment in progress instead of running at the same time

### Added — Node.js 26 on the server, in one command
- The server still runs Node.js 20, which no longer gets security fixes (since April 2026). `sudo bash scripts/node-upgrade.sh` moves it to **Node.js 26** (the LTS, maintained until April 2029): NodeSource's packages, pm2 onto the new version (its processes kept), then Nexus rebuilt for it (node-pty compiled again) and restarted, checked by its health. `… node-upgrade.sh 24` for another version, or to go back
- The CI tests everything on Node.js 26; a new server is installed with it (`setup-server.sh`); each deploy says when the server's Node.js is no longer maintained

### Changed — The development tools
- **TypeScript 6**, **ESLint 10** (its new configuration format, `eslint.config.mjs`, with the same rules), typescript-eslint 8, eslint-plugin-react-hooks 7, concurrently 10, and the CI's GitHub Actions (checkout, setup-node, upload-artifact 7). Five values written and never read, found by ESLint 10, removed
- Held back on purpose (Dependabot leaves them alone): TypeScript 7, not yet supported by the linter and the test runner; undici and the Node.js types, which follow the server's Node.js version

### Changed — Tailwind CSS 4
- The interface is built with **Tailwind CSS 4** (and tailwind-merge 3): the pages look exactly as before — 68 screenshots (every page, iPhone and desktop, light and dark) compared pixel by pixel with Tailwind 3, the only differences being live numbers — and the 79 end-to-end tests pass
- The theme lives in `index.css` (`@theme inline`): each class uses the design token itself, so light text over an image or a sheet stays as it was (read once for the whole page, it turned dark over the artwork in light mode)
- Tailwind 4 needs Safari 16.4 / Chrome 111 or newer

### Changed — New major versions of the interface's packages
- **React 19** (and zustand 5, framer-motion 14, Lucide 1, date-fns 4, pdf.js 6, xterm 6): every page works as before (126 interface tests, 79 end-to-end tests, screenshots on iPhone and desktop)
- Lucide 1 no longer draws brand logos: the YouTube section's icon is now a play button in a rounded square
- The manga reader's PDF pages are drawn the way pdf.js 6 asks (the canvas itself)

### Changed — New major versions of the server's packages
- **Express 5** (and helmet 8, express-rate-limit 8, bcryptjs 3, dotenv 18, mime-types 3, web-push 4, Jest 30): every page, stream, download, sign-in, notification and test works as before (454 server tests, 79 end-to-end tests). What Express 5 changed is kept as it was for Nexus: query strings with lists, an empty body, files sent from a hidden folder
- chokidar removed (no longer used); undici stays on 6.x until the server's Node.js is known (its next versions need Node 20.18 / 22.19)

### Changed — Updates by themselves, tests on every change, no known vulnerability
- **Automatic updates**: every Monday Dependabot proposes the new versions of the packages (and of the CI's actions); patches and minor versions come together in one pull request that merges itself once the whole CI is green, then the server deploys it like any change. A new major version waits in its own pull request (it may need code changes)
- **The end-to-end tests run in the CI** on every change (79 Playwright tests on the production build, a throw-away database, real media files): a regression only they catch no longer reaches the server. Two tests that depended on timing made reliable (the IPTV player asking the conversion at once, the « IPTV seulement » account)
- **Dependencies brought up to date, `npm audit` at 0**: socket.io / engine.io / ws (a denial of service through the live statistics and download sockets), Vite 5 → 8 (Rolldown: the interface builds in under 2 s), Vitest 1 → 5, the React plugin 4 → 6, and every patch / minor version; Node 20.19+ or 22.12+ is needed to build

### Fixed — The copy of the whole server never reached the end
- Every night since it was switched on, the copy stopped after about 15 minutes (« Copie du serveur ratée : unable to save snapshot: 500 Internal Server Error »): restic sent it straight to Google Drive, and as soon as one upload stayed stuck for 15 minutes it gave the whole night up and lost what it had sent — Drive held more and more pieces, but never one whole copy
- The copy is now made **on the server first** (`/var/backups/nexus-server/depot`, where a connection problem cannot break it), then sent to Google Drive by rclone, which retries each file and only sends what is not there yet: **4 hours a night at most** (`SERVER_SEND_HOURS`), the rest the next night from where it stopped. The order keeps the copy on Drive whole at every moment (the data, then the index, then the snapshot, the clean-up last), so `restaurer-serveur.sh` works as before
- The pieces left on Drive by the copies that never finished (no snapshot in them) are removed the first time; a copy that could be restored would be kept aside (« serveur-ancien-… »)
- 5 GB always stay free on the server's disk (`SERVER_MIN_FREE`; the first copy checks its size first) — `SERVER_REPO` puts it on another disk
- `status` shows the copy on the server, where the sending stands, the progress while it runs (« envoi sur Google Drive — 1.2 GiB / 5 GiB, 24 % ») and why the last one failed in plain words (Drive full, Google connection expired…); everything restic and rclone said is kept in `/var/backups/nexus/serveur-dernier.log`. `sudo bash scripts/backup.sh serveur maintenant` makes one now, in the background

### Fixed — A manga downloaded from anime-sama is recognised by the names the site gives it
- anime-sama calls Boruto: Naruto Next Generations just « Boruto », and on MangaDex a fan-coloured one-shot is also called « Boruto ». Downloading a manga now keeps, next to its chapters (`.nexus.json`), the names anime-sama gives the work (« Boruto », « Boruto : Naruto Next Generations »…); the library asks MangaDex for those names too (3 at most) and the best one decides — no need to choose by hand for what comes from anime-sama
- Without those names (a manga from elsewhere, or downloaded before): a derived work (fan-coloured, one-shot…) never wins a near tie against the work itself any more, and weighs less (the owner's list showed the one-shot first with a tie); the folder's last chapter matching a finished work counts more. « Pas le bon titre ? » stays for the rest

### Added — « Pas le bon titre ? » on a manga's page (admins)
- When the automatic MangaDex match is still wrong (Boruto stayed « Kawaki's Childhood (Fan colored) »), **Informations › Pas le bon titre ?** lists the works MangaDex knows under the folder's name — searched by the server, another name can be typed — with their cover, year, chapters, status and « Version dérivée » for fan-coloured versions, one-shots…; the one in use says « Actuel ». The work chosen gives its title, cover, synopsis and genres; **later scans keep it** (`media_items.match_manual`, migration 024) and never look that manga up again. Chapters, reading progress and « Ma liste » stay
- Server: `GET /api/media/:id/manga-matches?q=`, `POST /api/media/:id/manga-match` (admins, `services/mangaMatch.ts`); covers through the image proxy

### Fixed — A manga shown under the wrong title and cover (« Boruto » → « Kawaki's Childhood (Fan colored) »)
- anime-sama names Boruto: Naruto Next Generations just « Boruto »; MangaDex's search for it returns the whole family (Two Blue Vortex, fan-coloured versions, one-shots), and a fan-coloured one-shot whose other name is « Boruto » won. Derived works (fan colored, official colored, doujinshi, one-shot, anthology) now come last unless the folder names them; the folder's chapters must fit (more chapters here than a finished work has: not it; the same last chapter: a plus); near ties go to MangaDex's own relevance order
- Every manga of the library is looked up once more at the next scan (migration 023; opening Manga is enough): a better match replaces the title, cover and synopsis — chapters, reading progress and « Ma liste » stay
- The title page no longer says « 0 chapitre lu »: only « Chapitre 1 en cours, page 4 » until a chapter is read

### Changed — Automatic downloads: anime-sama's new chapters and episodes as soon as they come out
- anime-sama's home page lists what was just added (« Derniers scans ajoutés », « Derniers épisodes ajoutés »). Nexus now reads it **every 10 minutes** (`anisama.py --json --latest`, one page): a followed title that shows there with something new (« Chapitre 13 à 15 ») is checked at once and its new chapters / episodes are queued — a chapter is downloaded within minutes of its release instead of up to a day later. A card already seen is not checked again; with no anime-sama title followed, the site is not asked at all
- Every followed title (anime-sama and movix) is also checked **every 6 hours** (was once a day), in case one never showed on the home page
- The switch says how fast: « dès leur sortie (vérifié toutes les 10 min) » for anime-sama, « vérifié toutes les 6 h » for the others

### Added — The films site's address follows the site
- The films site (`films.py`) changes domain now and then (tiprov.com → **zotrof.com**, the new address, now the default). The script no longer has its address written once for all: the one that works is kept in `downloaders/data/films_site.json` (kept by updates), and **when it stops answering, the script finds the new one by itself** — a redirect to the new domain, a « nouvelle adresse » link (or a domain written next to it) on the page that still answers, the other addresses the site showed while it worked (links shaped like its home, `/<code>/home/<nom>`). The address that works is remembered at once; nothing to change in the script
- A film found before the move is downloaded from the new domain (same film, new code in its address)
- **Réglages › Bibliothèque › Site de films** (admins): the address used and how it came (« Nouvelle adresse trouvée toute seule le … »); **Changer…** to paste a new link when the site could not be followed (it is tried first). When nothing answers, the error of the search says so
- **Notifications** (admins' devices, like the other notifications): **« Site de films en panne »** as soon as it stops answering, then **« Site de films : nouvelle adresse »** (« Nexus est passé tout seul de tiprov.com à zotrof.com. Rien à faire. ») or **« Site de films : à toi de jouer »** when it could not find it (paste the link in Réglages); **« ça remarche »** once a pasted link works. Once per change, never repeated. Nexus checks the site every 6 hours (`films.py --json --site`, also after each search or download of a film), so a site down is known before a search fails. The Réglages row turns red while it is down
- An address found on a page never points the server to its own network (localhost, private addresses)
- The original in `/media/scripts` is untouched: it keeps its own address

### Added — Séries and animes: « Marquer comme vu », the episodes watched
- Like the mangas' chapters: a long press (right click on a computer) on an episode — **« Marquer comme vu / non vu »**, « Marquer comme vus jusqu’à S2, É5 » (the seasons before included, to catch up in one go), « Marquer la saison 2 comme vue » — or **« Sélectionner »** next to the season: tap the episodes (shift-click a range), « Tout sélectionner », then « Marquer comme vu (N) » / « Non vu »
- The episodes say it: « Épisode 3 · Vu » and its ✓; the season says « 10 épisodes · 4 vus » (« tous vus »). An episode watched to the end by the player counts as before
- The play button follows: « Reprendre · S1 É4 » (the episode in progress), else « Lire · » the one after the furthest watched (into the next season; a gap left behind comes after), « Revoir · S1 É1 » once everything is watched (specials aside). The player opened without an episode goes to the same one. Marking keeps the season shown
- « Non vu » forgets the episode (position included, out of « Reprendre »); « Vu » takes it out of « Reprendre ». Per account. Server: `POST /api/media/:id/episodes/watched` (`services/watchedEpisodes.ts`)

### Fixed — Manga reader: « Page N illisible »
- **Long webtoon strips**: the server turns each page into a light WebP, and WebP stops at 16 383 px high — a taller strip always failed (« Page 3 illisible »). Such a page now comes as a JPEG (never enlarged); a page the server cannot prepare is written in its log with the reason
- A page that fails is asked again once by itself, then shows **« Réessayer »**; a reader left open longer than its reading permission (6 h) gets a new one and goes on; a copy on the device that cannot be read back is downloaded again
- **« Continuer » in vertical reading** stays on its page while the pages above it arrive (on iPhone a long strip above pushed it thousands of pixels down), until you move yourself; the pages around it load first

### Added — Manga: reading progress, « Continuer », « Marquer comme lu »
- Nexus remembers where each account is in each manga: the page reached in every chapter (saved as you read, page by page or in vertical scrolling), and a chapter read to its last page is **read**. The chapters show it: « ✓ Lu » (title greyed) or « Page 12 sur 40 » in blue for one being read; the chapters' header says how many are read
- The title's button follows: **« Commencer »**, then **« Continuer · Chapitre N »** — the chapter being read, opened at the page left — or, when the last one opened is finished, the next one after the furthest read; « Relire » once everything is read. A line under the buttons sums it up (« 12 chapitres lus · Chapitre 13 en cours, page 7 »). Versions (colour / black & white) are one chapter: read in one, read in both, and « Continuer » stays in the version being read
- **Marquer comme lu / non lu**: a long press (right click on a computer) on a chapter — also « Marquer comme lus jusqu’au chapitre N » to catch up in one go — or **« Sélectionner »**: tap the chapters (shift-click a range on a computer, « Sélectionner jusqu’ici » in the menu), « Tout sélectionner », then « Marquer comme lu (N) » / « non lu ». A chapter already started keeps its page
- Server: `read_history` (already in the schema, unused until now), `services/readProgress.ts`; `GET|POST /api/media/:id/reading`, `POST /api/media/chapters/:chapterId/reading`

### Added — Manga reader: zoom with two fingers, double tap to zoom out
- On a phone or a tablet the reader zooms by itself, like Apple Books: two fingers enlarge the page (up to 4 ×) around them, a **double tap zooms back out** — or, at the page's size, zooms in (2.5 ×) where it was tapped. Vertical reading: the zoom is the pages' width, so the page scrolls both ways as usual; page by page: the page is enlarged and moved with one finger, and turns again once back to its size (the edges still turn pages, a double tap in the middle zooms)
- The browser's own zoom is off in the reader (it enlarged the bars too, and nothing brought it back). A single tap still shows / hides the bars, a double tap never does. Desktop: a double click puts the zoom back to 100 %

### Added — A copy of the whole server, to rebuild it on a new machine
- `sudo bash scripts/backup.sh serveur` (once, after `drive`): every night, after the usual backup, restic copies to Google Drive (« Sauvegardes Nexus/serveur ») everything needed to rebuild the server — `/etc`, the accounts' folders, `/root`, `/opt` (Nexus with its `.env`, Jarvis…), `/srv`, `/usr/local`, `/var` (its useful part), `/media/scripts`, every database (`pg_dumpall`), and a description of the machine (installed packages, services switched on, disks and mounts, global npm tools, Docker, the list of the media files, what is left out). Encrypted with the backups' passphrase, only what changed is sent after the first time, 7 daily / 4 weekly / 6 monthly copies kept; the first copy runs in the background (`status` shows its progress), and the size to send and the free space on Drive are shown first
- Left out on purpose: what the system and its packages give back (`/usr`, `/boot`…), caches, `node_modules` and Python venvs (rebuilt), the media files themselves (only their list), files over 1 GB (listed, `SERVER_MAX_FILE`)
- **`scripts/restaurer-serveur.sh`** (also put on Drive with a `LISEZ-MOI.txt`): on a new Ubuntu, connects Google Drive (same way as `drive`), asks the passphrase, brings the chosen copy back into `/var/restauration-nexus`, shows it, and after « RESTAURER »: apt sources, keys and packages, accounts (same ids, passwords and groups), files (`/etc` but what belongs to the machine — fstab, network, boot — kept in `/root/ancienne-config`), owners of system accounts whose id changed, databases, Nexus rebuilt and started by pm2, venvs and node_modules rebuilt from their requirements / lock files, services switched on, the disks still there mounted again, the server's name; a log, and a list of what could not be done

### Fixed — Connecting Google Drive from the iPhone
- The Google link of `backup.sh drive` is long and spreads over several rows of the terminal; on a touch screen it could not be tapped, and a long press opened only a piece of it (« https://2fwww.googleapis.com/ »). Nexus' Terminal now shows the last address on screen, joined back whole, in a glass capsule at the bottom: **« Ouvrir accounts.google.com »**, copy, hide (`pages/terminal/links.ts`)
- The capsule never offers the server's own addresses (`127.0.0.1`, `localhost`: opened on a phone, they are the phone): the script's hint « 127.0.0.1:53682/?state=… » had replaced the Google link in it. A piece of the Google link pasted instead of the address (`202264815644.apps.googleusercontent.com`) gets its own explanation
- `backup.sh drive` stopped with Ctrl+C no longer leaves rclone waiting on its port (the next run said « rclone n'a pas démarré la connexion »): it is stopped with the script, and one left by an older run is closed first; the instructions say where the button and « Coller » are, and how to copy the address on iPhone

### Added — Backups on Google Drive
- `sudo bash scripts/backup.sh drive` (once, also from Nexus' Terminal on the iPhone): connects your Google account through rclone (only the `drive.file` access: it sees the files it created, never the rest of the Drive) and asks a passphrase; from then on **each backup is also sent to Google Drive, encrypted** (gpg AES-256) in « Sauvegardes Nexus », the last 14 kept there. No browser on the server needed: the Google link opens on any device, and the address the browser ends on is pasted into the terminal
- A Drive that fails never fails the backup: `status` says when the last one was sent (or why not) and lists those on Drive; `drive get [date]` brings one back (opened), `restore` also takes a `.gpg` from Drive; `drive off` stops sending
- **A backup before each update that changes the database** (`scripts/migrate-db.sh`, before the first pending migration), sent to Drive too; `deploy.sh` keeps the installed copy of the backup script up to date

### Added — Names for Jellyfin (automatic renaming)
- The films, séries and animes take the names Jellyfin recognises: films `Titre (Année) [tmdbid-N]/Titre (Année).mkv` (a second version `… - 1080p`, a language folder `… - VF`), séries and animes `Titre (Année) [tmdbid-N]/Season 01/Titre S01E01.mkv` (specials `Season 00`), an anime film like a film. Subtitles (`.fr.srt`…) and Nexus' hints follow their video; the old empty folders go; the TMDB id is left next to the episodes (`.nexus.json`)
- **New downloads**: renamed as they finish (*Réglages › Bibliothèque › Noms pour Jellyfin*, on by default). A folder a script makes again for a title already renamed (anime-sama names its own) joins it: its episodes move in, its history and favourites too
- **The library already there**: *Renommer la bibliothèque › Vérifier…* shows each title « avant → après », then **Tout renommer**; **Annuler** puts a whole batch back (the last one is also in Réglages)
- Nexus follows the files (same rows: progress, « Reprendre », favourites, automatic downloads); never touched: a file being played or still written, a folder being downloaded (later), hidden files, manga and YouTube. Moves need no rights Nexus lacks (sudo when allowed, else the command to run). The download scripts keep finding a renamed folder (`nexus_cli.series_folder` prefers it), and « Remplacer » finds the renamed files of the version it replaces
- Jellyfin takes the new names at its next library scan (its own watched marks may start over for renamed titles)

### Fixed — IPTV picture converted with ffmpeg 8
- A bare MPEG-TS stream (not a playlist) was never converted with ffmpeg 8: its ffprobe accepts the HLS option `-extension_picky 0` for any stream, its ffmpeg refuses it. The option is now kept only when the stream is a playlist

### Added — Mangas offline (PWA)
- On a manga's page, in *Chapitres*: **Hors ligne**, a switch, **off by default** (nothing is kept on the phone otherwise). Switched on, this device keeps the next chapters from the one being read — **À garder**: 5, 10 (default), 25 or all — and they read without a connection (metro, plane). Chapters already read leave on their own to free the room; switched off, what it kept is removed. The switch says how many chapters and how much room
- **One chapter at a time** too, switch on or off: **↓** on a chapter's line keeps that one; it stays (read or not) until **✓** removes it; a chapter kept by the switch (grey arrow) is kept for good with a tap; a ring while it downloads (a tap cancels it)
- Without a connection: the app opens (the service worker keeps the app itself, ~4 MB, only while a manga is kept, and the kept mangas' covers), the manga's page and its chapters show as last seen, the reader opens the kept chapters (images, CBZ, PDF), and *Manga* shows « Sur cet appareil ». Downloads go on when the app is opened again or the connection comes back; the device asks the system to keep these files (`navigator.storage.persist`)
- The device stays signed in without a connection: only an answer from the server ends the session (a refresh that fails for lack of network no longer signs out). Signing out removes what was kept

### Fixed — Downloads in the iPhone app (home screen), sending into « / »
- In the app from the home screen, « Télécharger » (Fichiers, Transferts) opened a blank « about:blank » page: Nexus opened an empty page first, then sent it to the file once the stream token came, and iOS opens that page in a separate sheet Nexus can no longer steer. The token is now fetched ahead and the link built in the tap itself. In the app, a file (up to 1 GB) goes to the **share sheet** — « Enregistrer dans Fichiers », « Enregistrer l’image / la vidéo » (Photos), AirDrop — with its progress and « Annuler »; a bigger one, or a .zip, opens in the in-app browser sheet with its real link (« OK » brings Nexus back). In a browser, files are downloaded in place, without a new tab (`utils/saveFile.tsx`)
- Fichiers: sending a file into a folder that holds the Nexus installation (« / », `/home`, `/home/<user>`) was refused (« Protégé en écriture (dossier qui contient l’installation de Nexus) »). Such a folder now takes new files; only the folder itself stays protected (never renamed, moved or deleted), and a file named like the installation is refused (each new file is checked, `mv -T` with sudo)

### Added — Transferts (files between devices, in Aperçu)
- *Aperçu › Transferts* (admins only): **Envoyer des fichiers** from the iPhone (photos, videos, documents) or the computer (or drop them on it), up to 20 GB each, 50 at once, with the progress, the time left and « Annuler »; they arrive **at once** on the account's other open devices (list updated live, « Fichier reçu » wherever you are in Nexus, and a notification on the others — never on the device that sent them), to download there with their name; « Supprimer », « Tout effacer »; images are shown. Erased from the server after 7 days (`TRANSFERS_KEEP_DAYS`), instead of a separate file-sharing app
- Kept in `transfers/` of the installation (`TRANSFERS_DIR`; out of Git and of the backups) under an id, never under a name from the browser; refused before receiving it when the disk would have less than 2 GB left; the files cut off or left without a row are cleaned up every hour (migration 021)

### Added — Fichiers: progress, drag & drop, .zip
- Uploads show their progress (percent, size, time left) with « Annuler », several at once; on a computer, files **dropped** on the window go into the open folder
- **Télécharger (.zip)**: a folder (its menu, or « … › Télécharger le dossier (.zip) » on iPhone) or a selection of several items (toolbar, iPhone selection bar) in one download — stored, not compressed, its size known from the start (the browser shows the progress), nothing written on the server; links and secrets are left out

### Fixed — Downloaded names with accents
- A file downloaded from Fichiers named « Épisode été.mkv » arrived in Chrome as « �pisode �t�.mkv » (Express wrote the name in Latin-1): the name is now also sent in UTF-8 (`filename*`), whole in every browser

### Fixed — France 24 started in Spanish
- iptv-org keeps all of France 24's languages in one channel, French its main version; Free-TV lists the Spanish version with the very address of one of those streams, and Free-TV's streams came first: the French channel played Spanish. A channel's main version now always comes first (Free-TV's streams first inside it). 34 other channels started on another version the same way (Canale 5, AXN Black, CCTV-6…)

### Changed — The IPTV follows iptv-org within the hour
- iptv-org publishes its links once a day (its files are rebuilt at midnight UTC), Free-TV whenever its maintainers edit it. Nexus used to download the catalogue 24 hours after its previous download, so a new version could wait up to a day: now it asks **every hour** whether a source published a new version — a conditional request (ETag, « 304 Not Modified »), nothing downloaded — and refreshes as soon as one did; once a day at the latest
- *IPTV › Paramètres*: « Actualisation automatique » (was « quotidienne ») says so

### Added — « Mes chaînes » (IPTV channels added with their link)
- *IPTV › Paramètres › Mes chaînes* (admins): **Ajouter une chaîne…** with its name and stream link (.m3u8), and optionally its country and logo; **Ajouter plusieurs chaînes…** by pasting an M3U list or choosing a file; « Retirer » on each. Up to 2 000
- Shown at once **like the other channels**: in their country, first (home shelves and lists), in search, favourites, the player. A « FR - » prefix gives the country; Kodi tags are removed; from a list, films / series on demand, separators (dummy addresses), adult groups and links already added are left out, and counted
- The link (often with the account's credentials) stays on the server: never sent to a browser (only its host), played through Nexus' relay (and the IPTV VPN when it is on); kept by every refresh of the sources; never checked in the background (a provider counts each connection), only when opened
- **Logos** like the other channels: the one given (or the list's `tvg-logo`), else the logo of the same channel in the catalogue, else in iptv-org's database — channels without a free stream included (Canal+, beIN…), kept at each update (`logos` of the catalogue) — found by name without « HD », « FHD »… in the same country
- They replace the playlists of the previous version (migration 020)

### Changed — The IPTV apart for « user » accounts
- iPhone: « user » accounts get an **IPTV** tab of its own (Aperçu, Médias, IPTV, Manga, Réglages); the IPTV leaves the Médias tab and its sections menu. Desktop: the IPTV gets its own sidebar section, « Télévision ». Admins keep it under Médias (`iptvTab` in `components/shell/access.ts`)

### Changed — Admin account scripts off GitHub
- `scripts/create-admin.sh` and `scripts/delete-account.sh` leave the repository (`.gitignore`): they stay on the server only. `deploy.sh` puts them back once, from the last commit that had them (the update that removes them from Git would otherwise delete them there too), and the nightly backup (`scripts/backup.sh`) saves them

### Security — audit of the checklist
- **File manager**: secrets (`.env` and its copies, SSH / GnuPG / VPN keys, Nexus' Web Push keys, `/etc/default/nexus-*`, `/etc/shadow`…) are never read, downloaded, streamed, written, renamed, moved, deleted or uploaded from the browser, even through a symlink (`PROTECTED_FILE`); the Nexus folder (code, `.git`, `.gitignore`) and the folders holding it are read-only there. Uploads: 500 files at most at once
- **Sign-in**: an unknown name takes as long as a wrong password (same answer, same time); only strings are accepted; passwords 8 to 72 characters (bcrypt reads 72 bytes), in the interface, the server and `create-admin.sh`; the rate-limit message is in French
- **Requests**: bodies limited to 1 MB (10 MB for the file editor); broken JSON → 400, too big → 413, upload limits → 413, never a 500 with details; unexpected errors show details only in development
- **HTTPS**: a visitor who reached Cloudflare over http is redirected to https; HSTS one year (the local network keeps http)
- **Real visitor address**: only the tunnel on this machine (loopback) may give it; a device on the local network can no longer fake `X-Forwarded-For` to dodge the sign-in limit
- `JWT_SECRET` is required to start, and the placeholders of `.env.example` are refused (a warning when shorter than 32 characters); no more built-in fallback key for signed image / IPTV addresses
- **Access tokens** live 15 minutes by default and never more than an hour, whatever `JWT_EXPIRES_IN` says (`setup-server.sh` wrote 7 days); the app renews them by itself
- **Dependencies**: no known vulnerability left in what runs (`npm audit --omit=dev`): sharp 0.35, adm-zip 0.6, react-router 7.18, axios 1.21, compression, morgan, systeminformation, qs; unused `archiver` removed
- **Automatic backups**: `sudo bash scripts/backup.sh install` — the database (pg_dump) and the settings every night into `/var/backups/nexus` (root only, 14 kept, optional copy on another disk), `restore` with a safety backup first
- `.gitignore`: every `.env` copy, keys and backup files

### Added — What each account opens; the IPTV's own address; the VPN switch
- **Access per account**, chosen when an admin creates it and changed at once on its sheet (*Réglages › Utilisateurs*): « Médias + IPTV », « Médias » (no IPTV) or « IPTV seulement ». Enforced by the server (`requireMedia` / `requireIptv` on the API, streams and sockets: `NO_MEDIA_ACCESS`, `NO_IPTV_ACCESS`), the pages and tabs follow. Admins keep everything; existing accounts keep « Médias + IPTV »
- **The IPTV's own address** (*IPTV › Paramètres › Adresse de l’IPTV*): a Cloudflare subdomain (e.g. `iptv.mon-domaine.com`) to the same Nexus (`localhost:3001`). Opened there, Nexus shows the IPTV and the settings only (« Se connecter à l’IPTV »), for every account. An « IPTV seulement » account that opens the Nexus address is sent there to sign in; an account without the IPTV sees « Pas d’accès à l’IPTV » there. Any `iptv.` address works the same way
- **VPN switch** (*IPTV › Paramètres › VPN*, admins): « Utiliser le VPN » turns the installed VPN on or off without the terminal; off, the IPTV uses the server's normal connection

### Added — A VPN for the IPTV only
- `sudo bash scripts/iptv-vpn.sh install <provider WireGuard file>`: the IPTV (the streams the relay fetches, the checks, the guide, the YouTube / Twitch / Dailymotion lives) leaves through the VPN — to watch another country's channels — while the library, the downloads, TMDB, Cloudflare Tunnel and the updates keep the normal connection. wireproxy (WireGuard in user space, pinned v1.0.9 checked by SHA-256) opens a local HTTP proxy only the IPTV uses (`IPTV_PROXY`); no change to the server's routes
- If the VPN is down, the channels stop instead of going out directly
- *IPTV › Réglages › VPN* (admins): on / off, exit country and IP (« Vérifier »); `status` and `uninstall` in the script

### Changed — Correcting an account's duration
- Account sheet: « Durée du compte » (Illimité, 1 mois, 6 mois, 1 an, counted from today) corrects the limit at once; « Prolonger » adds to the current end. Times stay at the device's hour (showing them at the server's hour was tried and undone: the owner wants the hour where they are)

### Changed — « user » accounts: their settings and automatic downloads; any account duration; journal clean-up
- « user » accounts get back *Apparence*, their name and their password in *Réglages*, and the automatic downloads (« Téléchargement automatique » on a title, and in the download sheet). A title has one follow, shared like the library: whoever switches it on owns it (its downloads and notifications)
- Account duration: « Autre » to pick the last day yourself (the account closes at 23:59 that day); an existing account can be extended to a chosen date too (« Choisir une date… »)
- Journal des connexions: right click or long press on a line to remove it; « Tout afficher » / « Modifier » lists everything with a delete button per line and « Tout effacer… »; an account's lines can be cleared from its sheet
- `bash scripts/delete-account.sh <name>` deletes an account (admin or user) in the terminal, after typing its name again; never the last admin
- An automatic download whose owner was deleted keeps working (the admins are told when it lands)

### Added — Accounts: « user » accounts, connected devices, sign-in journal, session version
- **« user » accounts** (made by an admin in *Réglages › Utilisateurs*): médias, manga, their own downloads, and on *Aperçu* the storage only (disk + each library). *Réglages*: their name and e-mail, the library, notifications. No Jarvis, services, network, files, terminal or version. Enforced by the server, not only hidden
- Accounts **for a limited time** (1 month, 6 months, 1 year): refused once the date has passed (« Ce compte a expiré »), its devices signed out; an admin extends it or removes the limit. Admins also delete « user » accounts and sign an account out of every device
- **Admin accounts are made in the terminal only**: `bash scripts/create-admin.sh` now asks the name, e-mail and password (it set « password » before); resetting an account signs it out everywhere
- **Appareils connectés**: every signed-in device of every account — « iPhone · Safari », the place (« Lyon, Auvergne-Rhône-Alpes, France », given by Cloudflare from the IP), the IP, last activity — and « Déconnecter » ends it at once (its notifications too)
- **Journal des connexions**: every sign-in, successful or refused (wrong password, unknown name, expired account), kept 6 months. A **new device** sends a notification to the admins' devices
- **Session version**: changing the password signs every other device out at once; the device that changed it stays signed in
- **Notifications per device and per account**: a download's notification and live toast go only to the account that asked for it; a device's notifications end with its session and never reach the next account signed in on it

### Added — Jarvis can act in Nexus: downloads, library, IPTV
- Nexus lends its actions to Jarvis (`services/jarvisTools.ts`), so you can ask it in plain words: « télécharge les épisodes 1 à 12 de la saison 1 de One Piece en VOSTFR », « télécharge les chapitres 1100 à 1110 de One Piece », « télécharge Dune », « où en sont mes téléchargements ? », « mets France 24 », « analyse la bibliothèque des films », « fais le point sur ma bibliothèque », « supprime ce film » (with your approval)
- Jarvis searches every download source (anime-sama, movix, tiprov, OxTorrent, YouTube), picks the season, language, episodes or chapters, and queues them like the « Téléchargements » page; a torrent film gets the best version (1080p, shared, reasonable size)
- The library report counts titles, episodes and chapters, lists unrecognised titles and recent additions, and gives the free disk space; « Analyser » (films, series, animes, manga, YouTube) is now shared by the button and Jarvis (`services/libraryScan.ts`)
- Channels open in the Nexus player from a link in Jarvis' answer (links to Nexus pages are clickable); favourites can be added or removed
- Same rights as the interface: downloads and deletions stay admin-only, a title is deleted only after « Autoriser »
- Jarvis reads the list of actions itself (`GET /api/jarvis/tools/manifest`) and calls them (`POST /api/jarvis/tools/:name`) with the shared secret `JARVIS_TOOLS_SECRET` (`JARVIS_HOST_SECRET` on the Jarvis side): a new Nexus action needs no change in Jarvis

### Added — Jarvis, the personal assistant, in Nexus
- New page « Jarvis » (sidebar: Serveur, above Fichiers; iPhone: Aperçu › Jarvis): a conversation with Jarvis, the assistant that runs as its own service on the server (repository jarvis-backend, local model, free). Answers appear as they are written, with the tools Jarvis uses (server state, Docker, files, tasks, reminders, web…)
- Sensitive actions (command, container restart, file write) show « Autoriser / Refuser »; actions asked from another app (phone…) wait here for approval
- Microphone (speech recognition of the browser) and answers read aloud (speaker button), nothing to install
- Jarvis reminders and approval requests arrive as Nexus notifications on the phone
- Every account gets its own Jarvis with its Nexus role (terminal, files, Docker and services stay admin-only); the account named in `JARVIS_OWNER` shares the memory of the Jarvis terminal
- The Nexus backend relays every call (`/api/jarvis/*`): the Jarvis key (`JARVIS_API_KEY`) never reaches the browser

### Fixed — An anime film downloaded with anisama.py showed another title (« Your Name »)
- AniList's first search result for « Your Name » is a 2016 Suntory advert with the film's characters: the library showed « Suntory Minami Alps no Tennen Mizu ». The scanner now takes the result named like the folder (romaji, English, native or synonym), the best known one first; else AniList's first result
- An anime film (AniList format « Movie », or a folder holding only « Film » folders as anisama.py saves them) is looked up among TMDB films: the series search found an unrelated animated series (« In Your Name, Allah »), whose poster and backdrop were shown. Its artwork and IMDb id come from the TMDB film (`media_items.tmdb_kind`)
- Animes already in the library are looked up once more with the new matching (migration 016): opening the Animes page is enough; a better match replaces the old title, year and pictures

### Added — Automatic deployment from a private repository
- `sudo bash scripts/auto-deploy.sh set-token` saves a read-only GitHub token (checked at once); `deploy.sh` and `auto-deploy.sh` then pull `main` and read the CI result with it (`scripts/github-auth.sh`, token in environment variables only)
- A pull refused by GitHub now says so and how to fix it, instead of « no Internet? »
- CI artifacts (coverage, build) are kept 7 days instead of 90 (storage is limited for private repositories)

### Added — Manga: « Manhwa », « Manhua » and « Webtoon » pills
- Each title of the Manga library is filed by where it comes from and how it reads: manhwa (Korea), manhua (China), webtoon (long vertical strip). Told by MangaDex (original language, « Long Strip » / « Web Comic » tags), else by AniList (country of origin); nothing is guessed from the name
- Pills on the covers, the kind on the title page (« Manhwa · Webtoon · 179 chapitres »), and shelves « Manhwa », « Manhua », « Webtoons » on the Manga page
- Titles already in the library are looked up once more for it at the next scan (opening the Manga page is enough)

### Fixed — A downloaded film without its Apple TV artwork (Harry Potter)
- A title added by a download, or found by the automatic scan when a library opens, waited for the daily enrichment: meanwhile it showed its poster with the title written on it and its name in plain letters. Its title logo, textless key art and IMDb id are now fetched as soon as it is added (no IMDb dataset download for that)
- The daily enrichment fetches the artwork first, and an unreachable IMDb dataset no longer skips it
- IPTV playback details always say why a stream was converted

### Fixed — films.py: tiprov « erreur réseau (ContentDecodingError) »
- The site announces a compression its pages are not in. The page is now asked again without compression, and decoded by hand (gzip, deflate, brotli, zstd, else as it is) when it still comes labelled wrongly

### Changed — films.py: says why the films site is unreachable
- « Site de films inaccessible » now comes with the reason seen from the server: domain not found, no answer, connection refused, page not found (404), another HTTP error, anti-robot protection (Cloudflare), or a redirect to another address

### Changed — films.py: new site address
- The films script now reads `https://tiprov.com/fc3e940/home/tiprov` (the site moved from wadrox.com); the downloads screen names the site « tiprov »

### Fixed — Manga: pages reduced to a faint outline (Bleach chapter 1)
- Scan pages saved as 16-bit greyscale lost almost everything when the chapter PDF was built: Pillow clips such pages instead of scaling them, so all but the darkest lines turned white. Pages are now scaled to 8 bits first; transparent pages are laid on white
- Chapters already downloaded keep their damaged pages: delete them and download them again

### Fixed — IPTV: the conversion button on a channel that cannot be read
- Owner's screenshots: on a channel whose source refuses access, the button answered « Ce navigateur n’affiche pas son image… », which was not the trouble. It now says why the server does not convert (source not answering or refusing access, radio, ffmpeg missing, server busy), and is not offered once a channel is given up — the conversion was already tried by then

### Fixed — IPTV: broadcast streams passed on as they are (Gulli, M6…: sound without a picture on iPhone, « Lecture impossible » on a computer)
- Owner's report with the channel: a source that only starts its stream when asked, and passes broadcast video on as it is. The server now tells the player what each stream holds while it starts (ffprobe through the relay: codecs, interlaced or not), and the player asks for the conversion without waiting for the trouble: interlaced video Safari shows no frame of, Dolby sound (AC-3 / E-AC-3) outside Safari, MPEG-2, 10-bit H.264
- The conversion always re-encodes: progressive H.264 with a keyframe at the start of each segment and AAC sound (a mere repackaging keeps what the browser could not show)
- A channel no stream of which starts is tried through the server's conversion before « Lecture impossible »: slow sources, formats the browser refuses, bare MPEG-TS streams (now counted as available by the checker)
- New button in the player bar: « Image ou son absent ? Convertir par le serveur » — the viewer's own switch, remembered for the channel on this browser; pressed again, back to the stream as it is
- Sources slow to start get more time (relay 20 s, player 25 s for the first playlist)
- Playback details (three taps on « EN DIRECT ») also say what the stream holds
- Tests: backend (interlaced H.264 + AC-3 re-encoded, from a playlist and from bare MPEG-TS), frontend (which streams need the conversion in which browser), Python, E2E (Dolby, MPEG-TS, the button, Safari stand-in with an interlaced stream it shows / does not show)

### Fixed — IPTV on iPhone: a picture Safari knows but does not show
- Owner's report: a channel starts with its sound only; after leaving the app and pressing play again, the picture is there — without the stream being loaded again. Safari can know the size of a picture and show none of it: the player now asks the browser which frames it really shows (requestVideoFrameCallback) and, when none is shown after 3 s of sound, loads the stream again by itself, once. Only on a browser where that report was seen to work, so a healthy stream is never reloaded for nothing
- Playback details, hidden: three quick taps on « EN DIRECT » show what the browser really plays (Safari or hls.js, direct or converted, picture size, frames shown or not, number of loads, why it was loaded again) — to report a problem from a phone
- Tests: frontend, E2E with Chromium standing in for Safari (picture sized but no frame shown → loaded again; the details)

### Fixed — IPTV on iPhone: the picture only came after the channel was started again
- Sound-only variants are now left out by the server itself, before the playlist reaches the player (declared sound only, or without anything announced under the bitrate of every variant with a picture): Safari on iPhone reads streams by itself and could start on one, playing the sound over a black screen until the stream was loaded again
- Safari: when the sound runs for 3 s without a picture and the stream does hold one Safari reads (H.264, HEVC), the player loads it again by itself, once — what leaving and reopening the app did by hand. A radio is not reloaded; a format Safari does not read goes to the server's conversion as elsewhere
- Paused player (or a browser that refuses to start by itself): a large play button in the middle
- Tests: backend (variants left out, through the relay too; `?probe=1`), frontend, E2E with Chromium standing in for Safari (first load without a picture → loaded again; radio)

### Fixed — IPTV: channels with sound but no picture
- A playlist that lists a sound-only variant first (for slow networks) made the player start on it and never show the picture: those variants are now left out, the picture shows at once
- Video in a format the browser does not read (MPEG-2 from old broadcast encoders, HEVC on a browser without it, 10-bit H.264): the player notices (sound running, no picture), tries the channel's other streams, then asks the server, which converts the picture live to H.264 with ffmpeg (720p at most, two conversions at a time, stopped 30 s after the last viewer). Shown as « image convertie par le serveur »; the browser remembers the stream and asks for the conversion at once the next time
- A channel that sends no picture at all (a radio) says « Son uniquement » with its logo instead of a black screen; the sound goes on
- ffmpeg reads the stream through the Nexus relay (same safety checks and headers as the player), never a catalogue address itself
- Tests: backend (MPEG-2 converted to H.264, radio, errors), frontend (variants left out), E2E (the three cases in a real browser)

### Added — IPTV: Free-TV as a second source, Canada / France / Madagascar / US first
- The hand-picked playlist of Free-TV/IPTV (about 2 000 free channels) is merged into the iptv-org catalogue: same channel → one entry with the streams of both (Free-TV's tried first), otherwise a new channel. About 770 more channels; nothing is invented (what Free-TV does not say stays empty). iptv-org down: the catalogue is built from Free-TV alone
- Priority countries (Canada, France, Madagascar, United States by default, editable in Paramètres IPTV › Pays en priorité): a shelf per country on the IPTV home, first in every list (new « Priorité » order, the default; A→Z / Z→A still there), checked first in the background. Inside a country, the Free-TV order (the channels people expect) comes first
- A priority country without any free channel in the sources (Madagascar today) stays listed, saying so; its channels appear as soon as a source publishes one
- Channels listed as a YouTube / Twitch / Dailymotion live are played inside Nexus: the stream is looked up on the server with yt-dlp when the channel starts (« Recherche du direct sur YouTube… »), with an « Ouvrir sur YouTube » / « Site officiel » link when it cannot be played
- A stream the browser cannot play (web page, DASH, bare MPEG-TS) is no longer marked available: the channel says why. The player tries the stream that answered at the last check first, and shows the real reason when none starts
- Channel names sort without their accents (« Équidia » with the E)
- Tests: Python (Free-TV merge, marks, page look-up with a fake yt-dlp, unreadable formats), backend (priority order, sources, page streams), E2E (both sources, the four priority countries, a page stream plays)

### Added — IPTV: public TV channels (iptv-org)
- New « IPTV » section (sidebar Médias, and the Médias tab menu on iPhone): Accueil, Toutes les chaînes, Favoris, Pays, Catégories, Langues, Récemment regardées, Paramètres IPTV
- Catalogue from the public lists of iptv-org (about 12 000 channels): search, country / category / language filters, A→Z / Z→A, « Disponibles » (verified streams), loaded page by page, logos loaded lazily through the image cache
- Live player: HLS (native on Safari, hls.js elsewhere), play / pause, volume, full screen, picture in picture, previous / next channel, rewind when the stream allows it, falls back to the channel's other streams, clear French message when a stream is down or geo-blocked
- Favourites per user, reorderable; recently watched; « les plus regardées » from real plays on this server only
- Streams are relayed by the server (CORS, http streams, Referer / User-Agent) through signed addresses only: no open proxy, local addresses refused, stream addresses never sent to the browser
- Python module `downloaders/iptv/`: download with cache and mirrors, parsing, merge, careful stream checks (a few at a time, favourites first), XMLTV guide when an address is given (iptv-org publishes none); daily refresh in the background
- Tests: Python (parser, catalogue, cache, checker, guide), backend (catalogue, filters, favourites, relay safety), E2E (catalogue, filters, favourite, the player plays a demo stream, geo-blocked message)

### Changed — iPhone: switching tab is instant (tabs stay alive, like iOS)
- Each tab keeps its screen mounted while another one is shown: coming back to a tab shows it at once, exactly as it was left (no rebuild, no image reloaded, scroll position kept). Measured on a 4× slowed CPU: a return to a tab went from 70–230 ms of frozen screen to none
- A hidden tab keeps the address it was shown at and pauses its live work (the server stats of « Aperçu »)
- Coming back to a tab further down its page shows the full tab bar (the restored position no longer tucks it away)

### Fixed — tab bar lens stuck on a tab, quicker shrink
- A touch whose end never reached the bar (iOS took the gesture, the app went to the background, the page changed) left the lens stuck over a tab: it is now ended as cancelled
- The lens shrinks back into its pill faster (0.26 s instead of 0.4 s)

### Fixed — tab bar lens like Apple Music (owner's feedback)
- Letting go: the lens no longer vanishes at once; it glides to the chosen tab and shrinks smoothly back into its pill (CSS transitions, run by the compositor, so the page rendering at the same time cannot make it stutter)
- Quick taps: the lens pops out every time (at least 170 ms with a slight overshoot) then shrinks back, instead of staying stuck
- While touched, the whole bar swells a little (never past the lens) and turns clearer, brighter glass, then settles back

### Changed — iPhone tab bar closer to Apple Music (iOS 26)
- Glass: the light caught by the edge of a thick glass slab (bright top, shaded bottom, brighter curved ends like a lens) and a deeper shadow, so the bar reads as an object floating above the content
- Scrolling down a page tucks the bar away into a small capsule with the current tab (accent); scrolling back up, reaching the top or tapping the capsule brings it back
- Each tab is its own stack: switching back to a tab finds the page left in it (and its scroll position); tapping the current tab goes back to its root, and from there scrolls to the top
- Selection haptic on iPhone too (iOS 18+), where there was none
- The selected / magnified icon is drawn heavier, like the filled symbol of the active tab
- « Réduire les animations »: no lens, the selection changes at once

### Fixed — tab bar lens stuttering on iPhone after a tap
- The lens no longer shrinks when the finger lifts (Safari redrew its blur at every frame while the new page rendered: ~10 fps). It glides onto the chosen tab and fades out (a CSS opacity transition, done by the compositor), and the page changes right after the glide instead of during it

### Fixed — iPhone tab bar: switching tab by tapping looked glitchy
- Like Apple Music: after a tap the glass lens no longer vanishes where it was, it glides onto the chosen tab and melts into its pill
- The new tab appears at once (no more fade from blank), and its page renders without blocking the animation
- Section pages are loaded in the background after opening Nexus: the first visit of a tab no longer shows a spinner

### Changed — player controls better spread out on the phone
- Inline on a phone: smaller centre buttons (−10 s / Lecture / +10 s) centred in the picture, a slim timeline capsule at the bottom, and « Épisodes » / « Épisode suivant » as two glass capsules under the video instead of inside the bar; full screen keeps the larger controls
- A TV refusing the video now shows its reason in Nexus (it was sent as 502, which a proxy in front of Nexus replaces: « Request failed with status code 502 »)

### Fixed — player options on iPhone (owner's feedback)
- AirPlay / Image dans l’image / lock buttons moved up into the top bar next to « Retour » (they covered the +10 s button); in full screen they stay over the video
- iPhone, iPad, Mac: the cast button opens the system AirPlay list at once, i.e. every AirPlay TV on the phone's own network (Roku, Samsung, LG… TVs), not the server's. Safari now plays converted videos with its own HLS player, the only one AirPlay and Picture in Picture accept (hls.js was used on recent iPhones)
- Image dans l’image: iOS refuses it to apps opened from the Home Screen (Apple's limit, WebKit bug 303885). In that case the button explains it and offers « Ouvrir dans Safari » (same video, resumes at the same place), where Picture in Picture works, also automatically when Safari is left
- TVs found by the server (other browsers): the real reason when one refuses the video; a Roku refusing network commands says where to allow them (Contrôle par les applications mobiles › Permissif) and suggests AirPlay, since recent Roku OS versions removed « Play on Roku »

### Added — player: Diffuser (AirPlay, Chromecast, TVs), Picture in Picture, Épisodes, lock
- Top of the player, in a Liquid Glass capsule: « Diffuser », « Image dans l’image » and (touch screens) « Verrouiller »; in full screen a close button and the title on the left
- Diffuser: AirPlay on Apple devices (Apple TV and AirPlay TVs; a converted video switches to Safari's own HLS so AirPlay can send it), Chromecast / Google TV through the browser elsewhere, and the TVs the server finds on its network: DLNA / UPnP (Samsung, LG, Sony, Philips, many Android TV / Fire TV, Kodi, VLC…) and Roku. The TV reads the file from Nexus itself; the player turns into a remote (play / pause, ±10 s on DLNA, « Arrêter la diffusion » resumes on the device where the TV stopped) and the position is saved for « Reprendre ». `CAST_BASE_URL` sets the address the TV uses when the automatic one (server's LAN IP and port) is not reachable
- Image dans l’image: button, and Safari continues the video in Picture in Picture when the app is left; lock screen / Control Center show the title and poster with play / pause, ±10 s, position and « suivant » (Media Session)
- Touch screens: big centred −10 s / Lecture / +10 s (iOS player), a tap shows / hides the controls; the bar keeps the timeline. Series: « Épisodes » (panel over the video, also in full screen) and « Épisode suivant »
- « Verrouiller »: hides every control so a touch does nothing; a tap shows « Déverrouiller »

### Added — change your user name in Réglages
- Réglages › Nom d’utilisateur: type the new name, confirm with your password. 3 to 50 letters, digits, _ or -; a name (or e-mail) already used, whatever the case, is refused. The new name is shown at once and is the one to log in with (`PATCH /api/auth/username`)

### Changed — anime synopses and genres in French
- An anime's synopsis is now taken in French: TMDB's French synopsis first, else anime-sama's, AniList's English one only as a last resort; a French synopsis replaces the English one stored by earlier scans
- AniList genres are translated into French and refreshed. Existing animes are updated by « Analyser la bibliothèque »

### Changed — manga synopses and genres in French
- A manga's synopsis is now taken in French: MangaDex's French description first, else the French synopsis anime-sama's catalogue knows for this title, English only as a last resort. The MangaDex Markdown (links list, bold) is cleaned
- A French synopsis replaces the English one stored by earlier scans; genres (MangaDex tags) are translated into French and refreshed. Existing mangas are updated by « Analyser la bibliothèque »

### Changed — manga pages turn like a real book
- Page by page, the page now folds like paper: its corner follows the finger, its back shows with shadows along the crease, and the next page appears under it. Drag the page anywhere: towards the spine turns to the next page, away from it brings the previous one back; let go past the spine (or with a flick) to turn, otherwise the page falls back
- One tap still turns the page: on the outer edge the next one, on the spine side the previous one (with the same fold), in the middle the reader bars show / hide. Keyboard arrows and the desktop buttons use the fold too; right to left (manga): everything mirrored, the pictures never. Off with « Réduire les animations »
- Replaces the 3D page rotation added just before

### Fixed — « Page par page, de droite à gauche » showed mirrored pages
- The manga reading mode flipped every page like a mirror (text unreadable): pages are now shown as they are, only the turning direction changes. ← is the next page (keyboard and desktop arrows), → the previous one; swiping and the position slider already followed the direction
- The reading mode chosen last (vertical, page, right to left) is kept on the device

### Changed — « À la une » changes every hour
- The billboard draw (among all the titles of the section) now changes once an hour instead of at every visit: the same titles all hour long, others the next hour. The order comes from a hash of each title with the hour, nothing is stored

### Fixed — download progress could go back (« 0 chapter done » while one was)
- The progress of a download is saved after each event; two saves sent together could reach the database in the wrong order (« chapter 1 started » written over « chapter 1 done »), and stay so until the next event. Saves of a download now go one after the other

### Added — the library scans itself when a page opens
- Online lookups of a scan (TMDB, AniList, MangaDex) give up after 20 s: a site that never answered kept the scan running forever, and every other scan (downloads, pages opened, « Analyser ») was refused behind it
- Opening Films, Séries, Animes, Manga, YouTube or a title page runs a quick scan of that library: new files and new episodes / chapters (a download running…) appear without « Analyser la bibliothèque », the page refreshes itself. Skipped while another scan runs or when that library was scanned less than 10 s ago (`AUTO_SCAN_MIN_MS`)
- Quick scans (pages opened, each finished download) no longer ask AniList / MangaDex again for titles already in the library, which they did for every anime / manga at every scan: only new titles are looked up. « Analyser la bibliothèque » keeps the full scan

### Fixed — a new download could wait 10 s before starting; main CI red
- A download added while the queue was starting others was only picked up by the next check (10 s later): the queue now makes one more pass right away
- The test of « each finished chapter in the library » waited too little on a slow CI (that is what kept the previous version from being deployed)

### Changed — each finished episode / chapter is in the library at once
- A download of several episodes or chapters no longer waits for the whole job: every finished episode / chapter is added to the library a few seconds later (the rescans of items finished close together are grouped, at most one per 15 s; `DOWNLOADS_RESCAN_DELAY_MS`), so 30 chapters out of 50 can be read while the rest downloads
- Paused, cancelled or failed halfway: what was finished is added to the library too (before, only a complete job was)
- Manga (anime-sama): the pages of a chapter being downloaded go to a hidden folder, so a half chapter never shows up in the library
- YouTube: a pause / cancel arriving the instant yt-dlp starts no longer leaves it running alone (the stop now waits until it is registered)

### Fixed — no tab selected on a title page (iPhone tab bar, sidebar)
- A title page (a manga, a film…) is under the tab it was opened from; that was forgotten when the bar was created again (back from the full-screen reader / player) or when the app reopened directly on the page: no tab was blue. The tab is now kept, and a title page opened directly selects its own library (Manga for a manga, Médias / Films et séries for a film…)
- Sidebar (desktop): same; the selected section is also announced to VoiceOver (`aria-current`) on title pages

### Changed — « À la une » drawn at random among all the titles
- The billboard of Films, Séries, Animes (and YouTube) shows titles drawn at random among ALL the titles of that section, a new draw each time the page opens (it stays the same while the page is open). Before: 6 titles in a row among the 300 newest, the same ones all day
- Titles with a backdrop and a synopsis come first, so the billboard keeps its look; the others fill in when too few have one. New `GET /api/media/featured?type=…&count=…` (up to 20)

### Added — « Télécharger » on the page of a series, an anime or a manga
- Admin: a round download button next to « + » (series, animes) or a « Télécharger » button (mangas) opens the download sheet of that title on its site (movix for series, anime-sama for animes and mangas): seasons, languages, the episodes / chapters already downloaded marked, pick more and download them, without searching for the title again
- The title is found like the automatic downloads: from the downloads that made its files, else by its name on the site (a few seconds; the button waits, then opens). Not found: a message says so

### Fixed — « Ma liste » (the + buttons) did not work, and there was nowhere to see it
- Every « Ajouter à ma liste » button now shares one state: the billboard's « + » showed « + » even for a title already in the list (a tap then removed it), and the menu always said « Ajouter à ma liste » (removing a title already in it). They now show ✓ / « Retirer de ma liste » when the title is in the list, at once (no wait for the server)
- New « Ma liste » page (sidebar › Médias on desktop; « Films ⌄ » menu and the « Ma liste › » shelf on iPhone): the titles added, newest first, filtered by kind (Films, Séries, Animes, Manga, YouTube: only those present)
- « Ma liste » shelf in Films et séries, Animes, Manga (after « Reprendre »), with « Tout voir »

### Changed — « Supprimer de la bibliothèque » deletes the title everywhere
- The menu of a title (admin) deletes it everywhere: its files on the disk (a series / anime / manga: its folder; a film alone in its folder: the folder; a film next to others: its file and what goes with it — subtitles, `.nexus.json`), its row (episodes, chapters, progress, « Reprendre », lists and ratings), the downloads that made it (stopped if running), its follow (new episodes are no longer downloaded), the conversions being played and the keyframe indexes. Before, only the row was removed and the next scan brought the title back
- Never outside the library nor a library folder itself; a collection folder holding other films is never deleted whole. Files owned by root: the server's sudo password is asked, as in the file manager
- Deleting library files in the file manager also removes their titles, episodes, chapters, downloads and follows at once (no rescan needed)

### Fixed — movix films and episodes took very long to download
- ffmpeg fetched the HLS stream one segment after the other: the segments are now fetched 8 at a time (one kept-open connection per thread, 4 tries each), then ffmpeg only assembles the local copy (`-c copy`, a few seconds). About 5× faster with a host that is slow to answer (24 segments at 300 ms: 7.6 s → 1.4 s). Encrypted streams (AES-128) and master playlists (best quality) work; a direct MP4, a live stream, a separate audio track or another cipher are left to plain ffmpeg, as before, and so is a stream whose parallel download fails
- A paused or stopped download keeps its segments (hidden `.hls-…` folder next to the file, skipped by the library scan): the next try only fetches the missing ones
- films.py (French-stream sites) downloads its HLS streams the same way (with the site's cookies)
- Finding the stream in a web player no longer waits a fixed 5 s on each player (it goes on as soon as the stream is seen); a player that needs a click is clicked again every 10 s; the player's Origin header is passed on too

### Fixed — MP4 conversion lost the 5.1 sound
- A first audio track converted to AAC (DTS, AC-3, TrueHD…) keeps its channels: 5.1 stays 5.1 (448 kb/s); it was mixed down to stereo

### Changed — MKV films and episodes become MP4
- H.264 films / episodes in MKV (AVI, TS…) are converted to MP4 in the background, after each download and for those already in the library (owner's choice): read directly like the MP4 films that already work well (instant start and jumps, native full screen), same picture (copied, about 30 s for 2.5 GB). The first audio track is made AAC when it is not; other audio tracks (VF, VO…) and text subtitles are kept
- The MP4 replaces the MKV only once checked (same length, picture, as many audio tracks); title, progress and « Reprendre » follow the new file. Skipped: a film being watched, a file written less than a minute ago, not enough free space, a folder Nexus cannot write. `MP4_CONVERT=off` turns it off
- Never converted (nothing is ever lost): HEVC films (they need re-encoding) and files with subtitles drawn as pictures (PGS / DVD, Blu-ray rips; an MP4 cannot hold them). Text subtitles (SRT, ASS) and subtitles burnt into the picture are kept. Files not converted keep the keyframe index

### Fixed — « Reprendre » right after leaving a film started from 0; dragging the timeline
- Dragging the iPhone timeline over a converted film asked for many positions in one second, each restarting the conversion: a far jump now starts ffmpeg only when no other one follows within 0.3 s, and the positions only passed over are dropped at once
- The player read the resume position from its cache (the one from before watching: nothing for a first watch → from 0) and could read it before the save made when leaving had arrived: it now always reads the saved position, after that save

### Fixed — « Reprendre » on iPhone (again), jumping far in an MKV film, up-to-date progress
- Leaving a film / an episode (or reaching its end) refreshes « Reprendre », the title page's « Reprendre · 67 % » and the next resume position at once; before, they were only updated after a library scan or a reload (and reopening the film within 30 s resumed at the old position)
- The resume position was given up 20 s after the player opened; the iPhone loads nothing before ▶ is tapped, so it was often given up before playing: it now counts from when playback really starts
- Jumping to the middle of an MKV film no longer waits for the copy to get there from the start: a copy starts right at that point (cut at the same keyframes, same timeline; the piece before the keyframe ffmpeg lands on is not served), like MP4 films

### Fixed — « Reprendre » started from the beginning (iPhone)
- The iPhone ignores a position set before the video can play: the resume position is now set again on every media event until the video really is there (given up after 20 s or when the user moves the position)
- Nothing is saved before the resume position is reached: starting from 0 by mistake no longer overwrote the saved position nor removed the film from « Reprendre »

### Changed — MKV films start at once, like Netflix
- Films / episodes whose picture is only copied (MKV H.264…) start in 2-3 s with the whole film in the player (iPhone full screen included), instead of « Préparation de la vidéo… » for the whole file: Nexus reads each such file once in the background (after a scan, a download, and daily; low priority) and keeps the times where it can be cut (a few KB in backend/cache/keyframes). Playing it then gives the whole film at once and copies it in one run cut at those times (~190x real time on the server)
- A file not indexed yet is indexed when first played (« Préparation de la vidéo… » with its progress, about 30 s for 2.5 GB), then never again; the original files are never changed

### Fixed — « Préparation de la vidéo » very slow
- Films whose sound is already AAC / MP3 stereo (most WEB-DL / WEBRip MKV) keep it as it is instead of re-encoding it: on the server, re-encoding the sound (one CPU core, ~30x real time) was what made a 1 h 30 film take 3-4 min to prepare; copying it is limited by the disk only (~30 s for 2.5 GB). Measured on the owner's server

### Changed — converted films are whole in the player from the start
- A film that must be converted no longer shows only the part converted so far (iPhone full screen, timeline): the player gets the whole film at once, like series
  - re-encoded films (HEVC…): the playlist of the whole film is given at once and each part is converted when the player asks for it (a jump far ahead converts from there, without a new conversion of everything)
  - films whose video is only copied (MKV H.264…): prepared completely before playback (fast), « Préparation de la vidéo… 42 % »
- A paused converted film keeps its place: ffmpeg stops and restarts where the player asks

### Fixed — menus closing right after opening on iPhone
- A « … » menu (Reprendre cards…) closed by itself most of the time: the small scroll a tap causes (a shelf snapping back, the page settling, focusing the menu) or the viewport resizing when iOS moves its bars counted as « the user scrolled ». Only a real scroll (over 16 px) or a width change closes it now

### Added — « Retirer de Reprendre »
- Films, series and animes can be removed from « Reprendre »: « … » button on the card (always on iPhone, on hover on Mac) or long press / right click → « Retirer de Reprendre ». The progress is kept; watching the title again brings it back (migration 012)
- iPhone menus widen to fit their labels (no more « Retirer de Reprend… »)

### Fixed — Terminal keyboard
- On touch screens, the keys under the terminal (Esc, Tab, Ctrl+C…), Copier / Coller and the connection no longer open the soft keyboard: it opens only when the terminal itself is tapped (if it is already open, it stays open)

### Changed — Liquid Glass back button everywhere
- The back button of every page is a Liquid Glass capsule with the parent's name (« ‹ Manga »), like the player's « Retour » (iPhone: instead of blue text; over the billboard too; Mac: a glass button in the toolbar)

### Changed — iOS 26 menus
- On iPhone, the « … » menus (Terminal, Fichiers) and long-press menus grow out of the button / the pressed item as an iOS 26 Liquid Glass menu with icons, instead of the old iOS action sheet at the bottom
- In dark mode, the rim of large glass surfaces (menus, sheets, sidebar) is much softer: no more white border

### Fixed — « Taille : 0 o », English statuses
- A detail page no longer shows « Taille : 0 o »: an unknown size hides the row; a series' / anime's size is that of its episodes
- The status is in French (« ongoing », « RELEASING », « Returning Series » → « En cours »…)

### Changed — test notification
- The test notification says what it is (« Notifications activées ») instead of repeating « Nexus », like download notifications (« Échec du téléchargement »…); iOS already shows the app's name

### Fixed — a YouTube download that went on alone, broken videos
- A pause, a cancel or a restart of Nexus (deployment) now stops yt-dlp too: it ran in its own process group and went on alone while the next try worked on the same files (« Conversion failed », a .mp4 with no track). A script also stops by itself when Nexus is gone
- A video that cannot be read (no track) no longer counts as « déjà présent »: it is downloaded again
- A video already merged in the working folder (stopped while its thumbnail was added) is moved to the library instead of being downloaded again

### Fixed — a deployment ran the previous deploy.sh
- When an update changes `scripts/deploy.sh`, the deployment now runs the new version right after `git pull` (bash kept reading the old file, so deno was not installed by the deployment that brought it)

### Fixed — the merge of big YouTube videos was still stopped
- The merge stays protected even when its start is read before the last progress line (two outputs read at once): this race made the CI fail and could stop a merge on the server too
- yt-dlp reports the merge on its error output, which Nexus did not read for that: the merge of a big video was still stopped every 15 s. Checked on the server; the merge now always goes to the end
- deno is installed with yt-dlp (the server's Node 20 is too old for YouTube's checks), so formats do not go missing and 403s do not come back

### Fixed — big YouTube videos killed while being merged
- The 15 s stall restart stopped big videos while their image and sound were being merged (yt-dlp says nothing then): it now knows when the download is over (yt-dlp's post-processing progress) and never stops the merge; the queue shows « Assemblage de l'image et du son… »
- Videos whose image and sound were complete in the working folder are merged when downloaded again (no new download); a failure always says why (« YouTube n'envoie plus rien », yt-dlp's last message…)

### Fixed — YouTube downloads that freeze, half-downloaded files in the library
- A video stopped while its image and sound were being merged (a pause during the long silent merge) was then reported « déjà présent » and never finished: only a finished video counts now; downloading it again merges the complete streams already on disk (sizes checked against YouTube's) instead of downloading gigabytes again, otherwise downloads it again and removes the old pieces
- The queue shows « Assemblage de l'image et du son… » during the merge, so it no longer looks stuck
- A YouTube download that stops receiving data is restarted by itself after 15 s (it continues where it stopped, like a pause / resume by hand), up to 10 times; a dead connection now times out instead of waiting forever
- The video / audio parts yt-dlp writes while downloading go to a hidden folder, so « YouTube » no longer shows « … [id].f251 » / « … .temp » cards without a thumbnail; those already listed are removed at the next scan

### Fixed — YouTube downloads failed with « HTTP Error 403 »
- yt-dlp is kept up to date by itself (at every deployment and once a day), with yt-dlp-ejs, and uses Node.js to pass YouTube's checks when deno is not installed: the server's 8-month-old yt-dlp without a JavaScript runtime got « HTTP Error 403: Forbidden »
- A failed YouTube download says why in French (anti-bot check, private or removed video, yt-dlp too old…) instead of « Téléchargement YouTube impossible »

### Fixed — Attack on Titan was linked to its chibi spin-off
- An anime is linked to the best-known animated TMDB series of its year (most votes), not the first one TMDB lists: Attack on Titan had been linked to « Attack on Titan: Chibi Theater » (2013 too), hence the chibi picture and no logo. Every anime is linked again after the update (poster, logo, key art, IMDb rating)

### Fixed — animes scanned before get their TMDB series by themselves
- The background enrichment (after every update, scan, and once a day) also looks up the TMDB series of animes not linked yet: Attack on Titan, scanned before the better search, gets its poster with the title, its logo and key art without a new library scan

### Fixed — logos and pictures picked automatically
- Back to the previous picture rule (the best-rated one): Marty Supreme has its picture back; only a small fan picture (Attack on Titan's blurry chibi) is passed over when a picture at least 1000 px wide exists
- Title logos as before (the PNG logo, French, then English, then language-free): Dragon Ball Super and Bleach are back to what they were. Only a title with no PNG logo at all (Attack on Titan) takes an SVG one, if it has a transparent background; never another language. Every title is looked up again after the update

### Fixed — title logos in SVG
- Title logos that TMDB only has as SVG (Attack on Titan) can be used: the image cache turns them into PNG (an SVG is never served)

### Fixed — animes get real posters and the title logo
- The TMDB search also tries the folder name first and every title without its season / subtitle (AniList has one entry per season or movie, « Shingeki no Kyojin: The Final Season », TMDB one series « L'Attaque des Titans »), and is no longer skipped when AniList matched a movie / OVA
- Animes: besides AniList, the library scan finds the anime's TMDB series (animated series only, never a live-action remake; the closest to the AniList year), so animes get what films and series have: a poster with the title instead of AniList's textless cover, the title logo on the « À la une » billboard and the title page, textless key art and the IMDb rating. Already scanned animes are updated by the next library scan

### Fixed — tab bar: the selection is already there when the lens lets go
- iPhone tab bar: while the finger drags the lens, the (hidden) selection pill follows the tab under it, so when the finger lifts the pill appears in place right away instead of sliding over from the old tab afterwards; the tab's tint follows at once too

### Added — « MOINS » folds the synopsis back
- Title pages (iPhone and desktop): once « PLUS » has shown the whole synopsis, a « MOINS » capsule under it cuts it again

### Changed — touch screens feel like an installed app
- iPhone / iPad / Android: a long press no longer selects text, opens the link or image menu or a link preview, images cannot be dragged and double tap does not zoom. Nexus' own long-press menus still open; text fields and logs (service journal) keep copy / paste. Mouse and trackpad unchanged

### Fixed — « PLUS » on the synopsis on desktop
- Title pages on a computer: a long synopsis is cut at 5 lines with the « PLUS » capsule (like the Apple TV app and the iPhone), which shows all of it; it used to be cut with no way to read the rest

### Fixed — a series downloaded twice made two folders
- Also recognises a torrent's release folder (« Georgie.and.Mandys.First.Marriage.S02.1080p… »): the title is read before the season / quality tags; the folder named after the series is kept
- Every download of a series (movix, OxTorrent, automatic downloads) goes into the folder already there for it — same TMDB id, or same name once spaces, underscores and punctuation are ignored — instead of starting a second one (« Georgie & Mandy's First Marriage » and « Georgie_&_Mandy's_First_Marriage »). A second folder that already exists is merged into the first when the series is opened in Téléchargements or downloaded again

### Changed — One Piece colour and black & white are one manga
- anime-sama: another edition of the same scans (« Scans (noir et blanc) », colour) is no longer a separate result: it is a version of the manga, chosen like VF / VOSTFR (« Noir et blanc » / « Couleur »). Black & white comes first and is the default: it is the weekly release (One Piece: 1199 chapters, colour 1004). Downloaded into the manga's own folder (« One Piece/VF Noir et blanc »), so the library shows one manga, with its poster; editions downloaded before move there by themselves. One-shots and spin-offs stay separate
- Library: a manga with several versions (VF / VOSTFR, colour / black & white) shows one at a time with a version choice above its chapters; the reader stays in the version of the chapter opened

### Security — server journals are admin-only
- `GET /api/system/logs` and `GET /api/services/:name/logs` now require an admin (a regular account could read the whole system journal). Services page: regular accounts still see each service's state, but no longer the Start / Stop / Restart buttons or the journal (both answered 403)
- multer 1.x → 2.x (known denial-of-service fixes); CI runs on Node 22 (Node 20 is end-of-life)

### Changed — no blur at the top of the screen
- Every page: the top bar no longer blurs what scrolls under it (opaque page colour, then a short sharp fade), and its buttons (back, section menu, search / downloads / « … », open search field) no longer blur what is behind them and have no soft shadow halo (owner's request). Nothing else changes

### Changed — sharp top bar over the billboard
- iPhone: the bar buttons floating over the artwork (« Films ⌄ », search / downloads / « … », back) keep their glass rim and a light tint but no longer blur the artwork under them (owner's request); once scrolled past the artwork they are regular glass again

### Changed — Apple TV artwork, smoother tab bar
- Billboard and title pages use TMDB's image catalogue (`/images`, migration 007): the best-voted **textless key art** on iPhone, the **full-resolution textless backdrop** on larger screens, and the show's **title logo** (French first, then English; PNG only) instead of plain text, like the Apple TV app. Full-resolution files are downscaled once by the image cache (1290 px portrait / 2560 px landscape, logos keep their transparency). Fetched after each scan and daily, with the IMDb ratings
- Tab bar: no React render while the finger moves (motion values, springs, opacity cross-fade for the tint), so the lens follows at 60 fps; in dark mode the lens rim is much fainter (clear glass, not a white outline)

### Added — Top 10 ranked by IMDb
- Every film / series / anime with a TMDB id gets its IMDb id from TMDB (`external_ids`); once a day the official IMDb dataset `title.ratings.tsv.gz` (non-commercial use, refreshed daily by IMDb) is streamed and the IMDb rating and vote count of the library's titles are stored (migration 006). Nothing is scraped from imdb.com
- The Top 10 ranks by IMDb's weighted rating (IMDb Top 250 formula: m = 25 000 votes, C = 7.0) and shows « IMDb 8,7 » under each poster; TMDB's rating is the fallback when fewer than 3 titles have an IMDb score
- `POST /api/media/imdb/refresh` (admin) runs it now; `IMDB_RATINGS_URL`, `IMDB_SYNC=off` for tests

### Changed — iPhone: full-screen billboard, glass bar, Apple Music tab bar
- Home-screen app: the status bar is translucent (`black-translucent`), so the artwork goes under it like the Apple TV app (a soft shade keeps the clock readable on light pages)
- Médias, Manga, YouTube: no large title any more (the tab bar says where you are). At the top: « Films ⌄ » (a glass pull-down menu to switch Films / Séries / Animes / YouTube) and one glass capsule with the magnifying glass, Téléchargements and « … » (list view, filters, scan)
- The magnifying glass morphs into a glass search field across the bar (spring), with a round « × » to close it
- Billboard: swipe left / right (finger or mouse) to change title, the artwork follows the finger; taller on iPhone
- Tab bar like Apple Music on iOS 26: touching it turns the selection into a clear glass lens, larger than a tab and spilling over the bar, that follows the finger; the tabs under it are tinted and magnified; letting go selects the tab and the lens settles back into the pill on a spring

### Changed — title page on iPhone like the Apple TV app
- Taller artwork that goes progressively blurred and dark under the text; bold centred title, « Série · Drame · Comédie », a wide white « Lire le premier épisode / Reprendre · S1 É2 / Lire · S1 É3 » capsule and a round glass « + »; the synopsis on two lines with a glass « PLUS » capsule; « 2024 · 2 saisons ★ 7,4 » and badges
- Back button and bar buttons in glass circles / one glass capsule (iOS 26)
- « Saison 1 ⇅ »: the season is chosen in a Liquid Glass pull-down menu (new `PullDownMenu`, desktop too)
- Episodes on iPhone: one card per episode, the still on top and the text on a blurred copy of it

### Changed — Liquid Glass steps 6–7: YouTube and every page's toolbar
- YouTube like the Apple TV app: 16:9 thumbnails with 14 pt corners and a hairline rim, spring lift and pointer reflection on hover, the duration in a small clear-glass capsule, a white progress bar; channels as horizontal shelves
- Every page's toolbar (desktop) and navigation bar (iPhone) uses the iOS 26 / macOS 26 scroll edge effect instead of the old flat bar with a hairline: the content fades and blurs softly under the bar
- Search fields are one shared capsule component (`SearchField`, iOS 26 / macOS 26); toolbar icon buttons and pop-up menus are round / capsules
- Fixed: a text colour combined with a type size (`text-label` + `text-body`) lost its colour (class merging didn't know Nexus's type scale)

### Changed — Liquid Glass step 5: Manga like Apple Books
- Shelves of book covers: small 6 pt corners, a spine light and a soft shadow as if resting on a shelf, the title underneath; no billboard (« Nouveautés », « Les mieux notés », genres)
- Title page: the whole cover with its shadow, title and capsule buttons
- Reader: the chrome is floating clear glass (a capsule at the top with the chapter, a capsule at the bottom with the page slider), page arrows in glass, the chapters panel in glass; everything fades away while reading

### Changed — Liquid Glass step 4: video player
- The player's controls are clear Liquid Glass over the video (`.glass-media`: clear glass with the HIG's dimming for bright images): a 26 pt capsule control bar that fades in and settles on a spring, a round centre play button, the « Reprise à … » card and the « Retour » capsule

### Changed — Liquid Glass step 3b: title pages like the Apple TV app
- Films, séries and animes open on an immersive header: the artwork fills the top of the window (16:9 up to 80 % of its height, portrait key art on iPhone), with parallax; title, facts and rating, the white « Lecture / Reprendre · S1 É2 » capsule and the round glass « + » (Ma liste) over it; the episode up next and the synopsis beside them (under the artwork on iPhone). The back button is a round clear-glass button over the artwork on iPhone
- The clicked poster grows into that header (View Transitions API, Chrome / Safari 18), the rest cross-fades; the page shows at once with what the card knew, the rest arrives after
- Episodes: Apple TV row of 16:9 stills (« ÉPISODE 3 », title, synopsis, duration / date, progress, « Vu » badge, play button on hover); seasons as a capsule segmented control
- Loading: a skeleton instead of a spinner; a missing artwork shows a clean placeholder
- The page and its shelves share Apple TV's 40 / 25 px gutter. Manga keeps its whole cover (Apple Books, next step)

### Changed — Liquid Glass step 3a: Films / Séries / Animes like the Apple TV app
- Billboard (values measured on tv.apple.com): full-bleed artwork, 16:9 up to 90 % of the window, under the floating sidebar too (portrait key art on iPhone); the same three-layer gradient; title, facts and synopsis bottom-left (centred on iPhone); a white « Lecture » capsule (40 px), round clear-glass « + » (favourites) and « i » (details); carousel of up to 6 titles with cross-fade, slow Ken Burns zoom and pagination dots (20 px pitch); parallax while scrolling; pauses on hover
- The toolbar (desktop) and the large title (iPhone) float over the billboard in white, and become the glass bar once it has scrolled away
- Shelves: 17 / 19 pt bold titles, the title with its chevron opens the full list; cards in a snapping horizontal grid whose count follows the real width (8 across 1440 px, 144 px posters on iPhone), 20 / 10 px gaps, 40 / 25 px gutters; arrows on hover
- Cards: artwork only, 14 px corners and a hairline rim; on hover they lift on a spring with a stronger shadow and a light reflection that follows the pointer. « Reprendre » uses 16:9 cards with the progress bar and the episode written over the image; « Top 10 » with big ranks and the genre

### Changed — Liquid Glass design system (iOS 26 / macOS 26), step 1: tokens, controls, navigation
- `CLAUDE.md`: the permanent design rules (Liquid Glass only, sources in order: Apple's Figma kits, HIG, Apple TV, skills; glass only for navigation; springs; accessibility; check every visual change with Playwright)
- Tokens from Apple's official iOS 26 and macOS 26 Figma kits: iOS 26 blue, Liquid Glass materials (`.glass`, `.glass-strong`, `.glass-clear`: blur + saturation, the kit's thin side rim and specular light, light and dark), radii (capsule controls, 26 pt iOS groups, 34 pt large glass, 38 pt iPhone sheets), reduced transparency / increased contrast variants
- Springs with framer-motion (`src/design/motion.ts`), off when the system asks for reduced motion
- Desktop: the sidebar is a floating Liquid Glass panel 8 px inside the window (macOS 26 kit: 240 px, 32 px rows, 13 pt medium labels, bold section headers); the selection is a capsule that slides on a spring. Same sections as before
- iPhone: the tab bar is the iOS 26 floating glass capsule (62 pt, 54 pt tabs, selection capsule sliding on a spring)
- Buttons, segmented controls, search fields: capsules. Switch: the iOS 26 64 × 28 switch whose knob turns into clear glass while pressed. Menus, alerts, action sheets and toasts in Liquid Glass
- `e2e/shots.mjs`: screenshots of every page at 1440 and 390 px, dark and light

### Changed — OxTorrent: one card per film and per series
- Every release (720p, 1080p, 4K, VF, VOSTFR, MULTI…) used to be its own result. OxTorrent results are now grouped: one card per film (« 5 versions ») and per series (« 22 épisodes · 1 pack »). Release names are read with guessit when installed (deploy installs `python3-guessit`), with the script's own rules otherwise. Titles are compared without accents, punctuation or « the », and « and » == « & » (« Georgie.and.Mandys » and « Georgie & Mandy's » are one series). A release listed twice is kept once, up to 4 result pages are read, and the group gets its poster, year, synopsis and episode titles from TMDB
- Film sheet: every version with resolution, language, source, codec, size and seeders, sorted by quality then seeders, « Recommandé » on the best (1080p, well shared, reasonable size), versions nobody shares greyed out at the bottom, Résolution / Langue filters
- Series sheet: season, season packs on top, a preferred quality applied to every checked episode (the best version when it does not exist for one), a version chosen by hand by unfolding an episode
- Queue: the job keeps the version chosen (« S01E03 · 1080p MULTI »). Asking for another version of something already downloaded says « Déjà téléchargé en 720p MULTI » and offers to replace it: the old files are deleted once the new version is complete
- Nothing changes for anime-sama, movix, films.py and YouTube results (their sheet is the one from before OxTorrent)

### Fixed — download notifications
- A finished OxTorrent film sent its notification, but nothing showed it on the iPhone while Nexus was open (iOS shows no banner for an app in the foreground) and the server did not log successful sends
- Every download (anime-sama, movix, films, YouTube, OxTorrent) now ends with « Film terminé — Deadpool & Wolverine · 1080p MULTI », « Épisodes terminés — One Piece · épisodes 1–3 · VOSTFR », or « Échec du téléchargement — … — reason ». Touching it opens the title in the library once the rescan has found it (the queue otherwise)
- A live toast shows the same message in every open Nexus (admins), and touching it opens the title too
- The server logs every send (« Push download-…: sent to 1/1 device(s) ») and the subscriptions it removes after a 404 / 410; the progress bar reaches 100 % at the end

### Added — OxTorrent in Téléchargements
- New script `downloaders/oxtorrent.py`, made from the qBittorrent search plugin by CravateRouge, with the same `--json` protocol as films.py / movix.py / anisama.py (and a menu without `--json`). It searches OxTorrent (films, séries, animes; music, games and ebooks are left out), reads a torrent page (release, size, seeds, poster, synopsis) and downloads it with aria2
- The site changes domain often: the current one is read from the portal https://ww1.click/oxtorrent/ (its iframe), remembered a day, and can be forced with `OXTORRENT_URL`
- Results show language, quality, size and seeds (« MULTI · 2160p · 4.36 GB · 82 seeds »), right after anime-sama and before films.py / movix; a torrent is downloaded whole (no episode choice, no follow switch)
- Files: films in `<films>/<Titre (Année)>/` (video and subtitles only, samples left out), séries and animes in `<séries|animes>/<Titre>/` as the torrent has them; the exact TMDB id is written next to them for the library. While downloading, everything stays in a hidden `.part-oxtorrent-<id>` folder (resumed after a pause); not enough free space is said before starting
- `deploy.sh` installs aria2 when it is missing (`sudo apt-get install -y aria2`); migration 005 allows the new source in the queue

### Fixed — movix languages and recent episodes
- movix.py only asked two sources (links, purstream) that know neither the language nor recent episodes: Georgie & Mandy saison 3, out in VOSTFR on movix, failed. It now asks fstream and wiflix (what movix's own player uses) and tries the players of the asked language first (uqload first). Tested on the server: S3E1 VOSTFR downloaded, 213 MB
- The detail sheet only offers the languages that really exist: per season for series, per film; an episode missing in the chosen language is greyed out (« pas disponible en VF (seulement VOSTFR) »). Asking for it anyway fails right away with that message
- Follow switch: an episode out only in another language is not « known », so a VF follow gets it when the VF comes out

### Fixed — movix episodes not out yet
- A series season announced on TMDB but not hosted on movix yet (Georgie & Mandy's First Marriage, saison 3) failed with « Aucune source n'a fonctionné » after a minute per episode. Episodes not out yet (TMDB date to come, or placeholder title « Épisode N ») are now greyed out with dashed borders in the detail sheet and cannot be selected (« prochain le … »)
- When movix has no link for an episode, the job says « Épisode pas encore disponible sur movix (sortie le …) » right away instead of waiting 60 s for the web player
- Follow switch: announced episodes are no longer counted as already known, so they are downloaded the day they come out (they were skipped forever before)
- movix: a source whose stream was found but could not be saved no longer stops the search, the next sources are tried

### Changed — anime-sama search always live, catalogue rebuilt every day
- anime-sama is asked at every search, so new titles appear right away; the local catalogue completes the results (close spellings the site's search misses) and answers alone when the site does not
- The site's search had moved (old address 404, result cards without `title`): it now uses the site's own search box request, with the catalogue page as a second way; until now only the local catalogue answered. Loosely related titles the site adds (« kaiju » → Kaiji) are left out: every word searched must be in the title, its address or its other names
- Other scans of a page carry the work's name: « One Piece — Scans (noir et blanc) »
- The catalogue is rebuilt every day (`CATALOGUE_REFRESH_DAYS`, default 1) instead of every week; « Actualiser » still rebuilds it by hand. The date shown is the last full rebuild (`data/catalogue.updated`), searches adding titles no longer push the next rebuild back

### Added — anime-sama catalogue kept up to date
- The anime-sama catalogue (list of titles used by the search) is rebuilt from the site every week (`CATALOGUE_REFRESH_DAYS`, default 7); titles are only ever added, posters and descriptions already known are kept
- A search that finds nothing in the catalogue asks anime-sama directly and adds the new titles found
- Téléchargements: under the search field, « Catalogue anime-sama : N titres, mis à jour le … » with an « Actualiser » button (admin)

### Fixed — anime-sama pages read like a browser (audit of 88 titles)
- The page is read as the browser runs it: seasons the site disables with `/* */` or `//` comments and whole sections hidden in `<!-- -->` are ignored, real lines next to them are no longer lost (cause of the missing Naruto manga)
- The site's example links (`panneau("nom", "url")`) no longer create phantom seasons; a scan page answering 200 is no longer taken as proof that scans exist (fake manga results)
- Other scans of a page (one-shot, spin-off: `scan_one_shot`, `scan-boruto-…`) appear as their own manga
- « Sans fillers » for every season kind (`kaihs`, `film…hs`)
- Episode lists written by the site without closing quotes (Hunter x Hunter sans fillers, Star Butterfly saison 3 VF) are read in full

### Fixed — Naruto manga missing from anime-sama results
- anisama: the scans of a title are now always checked (2 quick requests) instead of only when the title page listed them where the script read it — the « Naruto » manga (700+ chapters) was missing
- anisama: the chapter list is asked with the title exactly as the site writes it (« Naruto  » with its spaces); the trimmed title answered « not found » and made the script fail. API errors no longer crash it
- anisama: « Sans fillers » seasons (`saison1hs`) are listed and downloadable

### Changed
- Download search results always come in the same order, whatever site answers first: anime (anime-sama), manga (anime-sama), films (films.py), films (movix), series (movix), then YouTube videos

### Fixed — downloaded series shown as another title
- A « One Piece » episode downloaded from movix (the 1999 anime, TMDB 37854) appeared in Séries as the 2023 live-action series: the library scan looked the folder name up on TMDB and took the most popular match. Downloads from movix now leave the exact TMDB id next to the files (`.nexus.json` in the series folder, `.<file>.nexus.json` for a film); the scan uses it instead of searching by name, and corrects a title already matched wrongly (metadata and episode titles). Hints are also written at startup for movix downloads finished before this update

### Changed
- Download results say where they come from: « 2 saisons · anime-sama », the detail sheet shows « Source : movix · script movix.py », and the queue shows the site of each job

### Fixed — push notifications refused by Apple
- iPhone notifications never arrived: the server signed them as `mailto:admin@localhost`, which Apple rejects (403 BadJwtToken). The sender is now `VAPID_SUBJECT`, else the public https address of Nexus (`FRONTEND_URL`), never localhost
- « Envoyer un test » says why a send failed (service and reason) instead of « Aucun appareil abonné »; opening Réglages sends this device's subscription to the server again, in case it was forgotten

### Changed — downloads on iPhone, anime badge, follow switch in the library
- iPhone: Téléchargements now lives in Médias (download button with the active count in the navigation bar of Films / Séries / Animes / YouTube; back goes to Médias) instead of Aperçu
- The anime badge reads « Animé/Série »
- The « Téléchargement automatique » switch is also on the library page of every anime, series and manga (off by default). Nexus finds the matching title on the site — from the downloads that created its files, else by its exact name — and follows the season / language downloaded last (else the latest season). `GET /api/downloads/follows/media/:id`

### Added — automatic downloads of new episodes / chapters (step 6, off by default)
- In the detail sheet of an anime, a series or a manga: « Télécharger automatiquement les nouveaux épisodes / chapitres ». Off unless switched on; it follows the season and language chosen in the sheet. What exists when it is switched on is never downloaded by itself — only what comes out afterwards
- Each followed title is checked once a day (one after the other, gentle with the sites); new episodes / chapters are added to the queue, so they get the usual progress and notifications. `GET|PUT /api/downloads/follows`, `POST /api/downloads/follows/check` (check now)

### Added — YouTube in Médias, push notifications (step 5, part 2)
- Médias › YouTube, next to Films / Séries / Animes (same switch on Mac and iPhone; the switch now shows on every video page on Mac too): the videos of `/media/youtube` as 16:9 thumbnails with title, channel and duration, newest download first or by title, optionally grouped by channel; playing resumes where you stopped
- The scanner indexes `/media/youtube` (`MediaScanner.scanYoutube`, `POST /api/media/scan/youtube`, part of full scans and of the rescan after a YouTube download): title, channel, duration and date from yt-dlp's `.info.json`, the `.jpg` next to the video as thumbnail (served by the image route, only from the library folders); old `/media/youtube/Titre.mp4` files are listed too
- Films saved by movix in language folders (`/media/films/VF/Titre_2020.mp4`) are now one film each instead of a single title « VF »
- PWA push notifications: Réglages › Notifications turns them on per device (iPhone: from the home-screen app); a notification when a download finishes or fails, opening the queue when tapped; « Envoyer un test ». VAPID keys generated once in `backend/data/vapid.json` (or `VAPID_*` in `.env`); devices that unsubscribed are forgotten
- Migration 004: media type `youtube` + `channel`, tables `push_subscriptions` and `follows`

### Added — « Téléchargements » page (step 5, part 1)
- New section Téléchargements (sidebar, ⌘K, and Aperçu on iPhone), admins only
- One search field queries the four scripts at once; cards appear as each script answers, with a discreet line for the ones still searching or that failed. Poster grid like the TV app on Mac (YouTube in 16:9 with the duration), big thumbnails list on iPhone; type filter Tout / Animés / Mangas / Films / Séries / YouTube; badges with one system colour per type; images that fail show a neutral placeholder
- Detail sheet (macOS sheet / iOS bottom sheet): season and language, episodes or chapters as number chips with a range « De … à … », « Tout sélectionner », already downloaded ones ticked; one button for a film or a video; duplicates ask before downloading again
- Queue: En cours / En attente / Terminés / Échecs with progress bars (chapter and page for manga; Mo, speed and time left for video), live over Socket.io; pause / resume / cancel / retry / remove from the context menu on Mac and by swiping the row on iPhone; « Ouvrir » plays the video or opens the manga reader
- `GET /api/downloads/:id/open` finds the downloaded file in the library

### Added — downloads backend (step 4 of « Téléchargements »)
- Table `downloads` (migration 003) and a queue worker: 2 jobs at a time (`DOWNLOADS_PARALLEL`), each runs the right script with `spawn` (arguments as an array, minimal environment without Nexus' secrets, own process group so pause / cancel also stop ffmpeg and the browser), reads its JSON Lines and saves the progress; jobs left running by a restart go back to the queue
- Admin API: `POST /api/downloads/search` (the four scripts in parallel, results streamed over Socket.io `/downloads` as `download:search_result`, one `download:search_done` per script, timeout per script), `GET /api/downloads/details`, `POST /api/downloads`, `GET /api/downloads`, `POST /api/downloads/:id/pause|resume|cancel|retry`, `DELETE /api/downloads/:id`; live `download:status` / `download:progress`
- Strict validation of ids, languages, seasons and episode / chapter lists; duplicates (same title and episodes / chapters already queued or done) answer 409 with the list instead of downloading again, unless forced
- When a download finishes, the library of its type is rescanned so it appears at once
- Search posters go through `/api/images/remote`, a cached image proxy that only serves URLs signed by the server
- `migrate-db.sh` gives tables created by migrations to the database owner

### Added — download scripts usable by Nexus (step 1 of « Téléchargements »)
- `downloaders/`: copies of the scripts of `/media/scripts` (anisama, films, movix, youtube; the originals stay untouched as a backup) with a non-interactive mode: `--json --search`, `--details`, `--download <id> [--season] [--lang] [--episodes|--chapters] --dest`. Output is JSON Lines (`result`, `details`, `item_start`, `progress`, `item_done`, `item_skipped`, `error`, `done`); without `--json` the menus work as before
- anisama: one title gives an `anime` and/or a `manga` result (season links vs `scan/` links of the site), with poster and synopsis kept in its catalogue; fixed for the site's new video host (ansembed) and dead mirror domains (each request now sends its own site as Referer)
- movix: the TMDB key is no longer written in the script (`TMDB_API_KEY` from the environment / Nexus' `.env`)
- youtube: search through yt-dlp metadata (thumbnail, duration, channel); downloads go to `/media/youtube/{Chaîne}/{Titre} [id].mp4` with the thumbnail `.jpg` (same name, also embedded) and `.info.json`
- Files being downloaded are named `.part-…` and renamed when complete, so a cut download is never taken for a finished one
- CI compiles the scripts and runs their unit tests

### Fixed — services and overview show the real state of the server
- Services are read from systemd (`systemctl show`) instead of `is-active`, which answered "inactive" for units that do not exist: services that are not installed now show "Non installé" (hidden from Aperçu) instead of "Arrêté"
- Cockpit is socket-activated: it now shows "Actif · à la demande" when its socket is listening, instead of "Arrêté"; Démarrer / Arrêter / Redémarrer act on the socket too, and its journal includes both units
- Wi-Fi uses the network manager actually installed (`WIFI_SERVICE`, wifi, NetworkManager, iwd, wpa_supplicant, systemd-networkd); the Wi-Fi watchdog and automatic deployment are listed too
- Service details: since when, memory used, started at boot, systemd units; states "Démarrage…" / "Arrêt…" are shown instead of "État inconnu"
- Memory in Aperçu no longer counts the Linux disk cache as used (total − available, like htop); free disk space is the space really writable

### Changed — Apple-like motion
- Buttons, links and cards shrink slightly under the finger / click and spring back when released (cards press more softly); list rows highlight at once and fade out on release, like iOS lists
- Pages slide in like iOS navigation on phones (push from the right, back from the left, fade between tabs) and fade in on Mac / iPad; each page keeps its own scroll position (a new page opens at the top, "back" returns where you were)
- Segmented controls: the selected thumb slides to the new choice; switches: the knob stretches while pressed; tab bar icons bounce when chosen; context menus pop open from where they were asked; artwork fades in once loaded
- Everything follows "Reduce motion"

### Fixed
- MangaDex matched the wrong title (a "One Piece" folder got "One Piece: Ace's Story—The Manga"): MangaDex sorted its results by latest upload, so licensed series without chapters on the site fell behind their spin-offs. The search now asks for relevance order, also compares alternative titles, ignores punctuation / accents, and prefers the closest title over one that only starts the same way
- A rescan now replaces a wrong MangaDex match already stored (title, cover, synopsis, genres); when MangaDex does not answer, the stored data is kept

### Removed
- The Scripts page (running `.py` / `.sh` files from `/media/scripts`) and its `/api/scripts` routes: it did not work and the space will be used for something else

### Changed — manga pages served like manga sites
- New `GET /api/media/chapters/:id/page/:n?w=` (stream token): every page (image folder, CBZ or PDF) is converted once by the server to a light WebP at the screen's width (sharp; PDFs via poppler `pdftoppm`), kept in `backend/cache/pages` and sent with an immutable cache header. A 2 MB scan becomes a few hundred KB; PDFs are no longer downloaded and drawn by the phone
- The server prepares the next 3 pages while one is read, and the reader downloads the next 4 in the background: turning the page is instant
- `deploy.sh` / `setup-server.sh` install `poppler-utils`; without it, PDF chapters fall back to PDF.js on the phone

### Changed — manga: first pages first, chapters kept on the device
- The server now answers Range requests for PDFs too (206): PDF.js only downloads what the page being read needs (first page of a 71 MB volume: ~2 MB instead of the whole file)
- Pages already read (PDF and images) are kept on the device (Cache Storage, last 40 chapters): coming back to a chapter shows them without downloading anything again. Needs HTTPS (or localhost); without it, reading works without the cache

### Fixed
- Manga PDF chapters stayed blank / loading on iPhone: they are now read with PDF.js (Mozilla's PDF reader, works in Safari) inside the Nexus reader, with the same modes as image chapters. The PDF is downloaded in one request (progress shown) because the server answers range requests with the whole file, which broke PDF.js and Safari's own viewer on big PDFs; pages are drawn only when they come near the screen
- Notifications were unreadable in dark mode (white text on the toast library's white background)

### Changed — interface redesigned like a native Apple app
- One design system in `src/design/tokens.css` (colours light / dark, type scale per device, radii, 4/8 spacing, motion, materials); Tailwind only reads these tokens. System font (SF Pro / SF Mono), Geist removed. One accent (system blue); green / orange / red only for states; darker accessible variants for coloured text (WCAG AA)
- Appearance Auto / Clair / Sombre (Auto follows the device and stays local; the server keeps storing light / dark)
- Adaptive app frame: translucent sidebar and toolbar on desktop (⌘K quick search, ⌘, for Réglages), collapsible sidebar on tablets, tab bar (Aperçu, Médias, Manga, Terminal, Réglages), Large Titles and back buttons on phones
- Components: Button, Toggle, SegmentedControl, TextField, GroupedList / ListRow, Sheet (macOS sheet / iOS bottom sheet with swipe to dismiss), ActionSheet, ContextMenu (right click / long press), StatSparkline, CapacityBar, EmptyState, Skeleton, Spinner; confirmations as macOS alerts / iOS action sheets; notifications as banners
- Overview like Activity Monitor (live 3-minute graphs), library like the TV app (featured title, shelves, Finder-like list view), title pages inside the app frame, AVKit-style player controls, Books-style manga reader, Terminal.app theme in light and dark, Finder / Files-like file manager (selection, keyboard, path bar, selection mode on phones), Services as list + detail, Réglages and Réseau as grouped lists, Apple ID-style sign-in
- PWA: manifest, app icon, Apple web-app meta tags (installable on the home screen)
- French units everywhere (6,1 Go, 2,4 Mo/s, 23 %); no emoji, no gradients, glows or neon; old styles, `StatCard`, `ServiceRow`, `notify.tsx` and the unused Plyr stylesheet removed
- Removed the overview's "Redémarrer" and "Mises à jour" buttons: they only displayed a message and did nothing
- Stopping or restarting a service now asks for confirmation (it can cut access to Nexus)

### Changed — immediate automatic deployment
- GitHub webhook `POST /api/deploy/webhook` (HMAC `X-Hub-Signature-256` with `DEPLOY_WEBHOOK_SECRET`, event "Workflow runs"): when the CI of a push to `main` is green, Nexus writes `logs/.deploy-request` and the systemd unit `nexus-auto-deploy.path` deploys immediately
- `auto-deploy.sh install` creates the secret in `backend/.env`, restarts Nexus and prints the webhook settings for GitHub; the timer becomes a 10-minute safety net; commits merged during a deployment are deployed right after it

### Added — automatic deployment
- `scripts/auto-deploy.sh install`: the server checks `main` every 2 minutes and runs `deploy.sh` by itself once the commit's CI is green (red CI → skipped; failing deployment retried 3 times; one run at a time; no CI result after 15 min → deployed anyway). Pull-based: no inbound SSH or GitHub secret. `status` shows the running version vs GitHub and the last deployments
- The disabled SSH "Deploy to Server" CI job is removed

### Fixed
- `wifi-watchdog.sh install` crashed with "Segmentation fault": its `install` function called itself instead of the `install` command

### Added — Wi-Fi watchdog for USB dongles
- `scripts/wifi-watchdog.sh install`: checks the Internet every minute (systemd timer, independent of Nexus) and repairs step by step — Wi-Fi service restart, interface down/up, then software USB replug of the dongle; turns off Wi-Fi power saving and USB autosuspend for the dongle. `status` shows the last repairs
- `deploy.sh` says clearly when the server has no Internet instead of a raw git error

### Added — full server access from Nexus
- File manager administrator mode: when an action is refused for lack of rights and the Nexus account has passwordless sudo, it is done with sudo — create folder/file, edit, rename, move (also between disks), delete, upload, list/read protected folders. What Nexus creates belongs to its account; an edited system file keeps its owner. `FILES_SUDO=off` disables it
- Terminal like Cockpit: real login shell of the account with a clean environment (Nexus' secrets are no longer inherited), `xterm-256color`, session kept on the server when leaving the page / losing the network (output replayed on return, closed after `TERMINAL_IDLE_MINUTES`, default 60), font size, copy / paste (Ctrl+Shift+C / V), clickable links, Unicode, "Réinitialiser", "Nouvelle session" after `exit`, "Reprendre ici" when opened elsewhere
- `deploy.sh` gives the library folders back to the Nexus account automatically when sudo needs no password
- Clear error messages for create / rename / upload / edit in the file manager

### Fixed
- Uploaded file names with accents were garbled ("Ã‰pisode")

### Security — forced deletion accepted any password
- With passwordless sudo (`NOPASSWD`, common on cloud servers), sudo checked nothing, so any password deleted the item. The password is now checked by the system (`unix_chkpwd`, the helper used for logins) before sudo runs, whatever the sudo configuration; if it cannot be checked, the forced deletion is refused

### Added — force a deletion with the server password
- When a deletion in the media library is refused for lack of rights (folder owned by root…), Nexus asks for the server account's password (the one used for `sudo`) and deletes it anyway
- Only inside the library folders (never a library/category folder itself, a system folder, or outside through a symlink or `../`); the password goes to `sudo` on stdin, is never stored or logged; `sudo -k` always re-checks it
- 5 wrong attempts → blocked 15 min (`SUDO_RATE_LIMIT_MAX`); cancelling shows the `chown` command to fix the rights for good

### Changed — confirmations and permission errors
- Confirmations (delete files, remove a title from the library, restart the server) use an in-app dialog instead of the browser's `confirm()`: clear title, what will happen, list of items, red "Supprimer" button, Escape / "Annuler" cancel
- "Permission denied" on deletion now names the folder that actually blocks it (deleting needs write access to the parent folder) and its owner; the error toast shows the `sudo chown` command with a "Copier" button
- `deploy.sh` warns when library folders do not belong to the Nexus user and prints the one-time fix

### Fixed — artwork, manga chapters, file deletion
- Anime covers never displayed: AniList serves them from `s4.anilist.co`, blocked by the CSP; MangaDex refuses hotlinked covers. All remote artwork now goes through a backend proxy with a disk cache (`/api/images/…`), with a clean placeholder when an image is missing
- Manga chapters: recursive discovery (image folders at any depth, PDF and CBZ/ZIP anywhere, one-shots), CBZ reader support, one broken manga no longer stops the scan; chapter list sorted by number with empty / error states
- Artwork is shown whole (object-fit: contain, 2:3 frame, blurred fill) on title pages, the billboard, cards and episode stills; text never overlaps it
- File deletion: clear messages (permission denied with the `chown` command, missing file, busy…), batch delete reporting each failure, protected system/library folders, `../` cannot escape `FILES_ROOT`, list refreshed after deletion

### Added — play every video in the browser
- ffprobe detects whether a file is browser-ready (MP4 + H.264 8-bit + AAC/MP3); if so it is streamed directly with range requests
- Otherwise the server converts it on the fly to HLS with ffmpeg: H.264 video is copied and only the audio is converted to AAC; HEVC/MPEG-4/10-bit… are re-encoded with `libx264 -preset veryfast` (max 1080p)
- Seeking anywhere: the conversion restarts at the requested position; ffmpeg is stopped when the player closes, the tab is hidden, or the player stops requesting segments
- Player: centered loading spinner (load / buffering), "Préparation de la vidéo…" while converting
- Fixed: the player reloaded the video (back to 0) on some re-renders

### Fixed (playback & deploy diagnostics)
- Playback progress was never really saved (the periodic save kept the first position); resume now works and "Recommencer" restarts from 0
- Unknown `/api/*` routes returned the SPA page with HTTP 200 instead of a 404 (an outdated backend looked "OK" to the UI)
- Backend reports its build (`/api/health`), the UI warns when it differs from the interface; `deploy.sh` verifies the running build; clear log when the port is already in use
- File manager keeps the current folder in the URL

### Added
- End-to-end test suite on the production build (`npm run e2e`)

### Security
- File manager (`/api/files/*`) is now admin-only; non-admin users can only stream/download inside `MEDIA_ROOT`
- Media URLs use a short-lived read-only *stream* token instead of the access token; tokens in URLs are redacted from access logs
- Typed JWTs (`access` / `refresh` / `stream`), optional `JWT_REFRESH_SECRET`, access tokens now last 15 min
- Refresh re-reads the user from the database (deleted or demoted users lose access)
- Rate limiting on login/refresh and on the API (streaming excluded)
- Script names validated against the scripts directory (no path traversal)
- `execFile` instead of shell `exec` for systemctl/journalctl; unused `runCommand` removed
- Upload filenames sanitized, `rename` rejects names containing a path, Range headers validated (416)

### Fixed
- Rescanning a manga no longer wipes reading progress (chapter upsert in a transaction)
- `.sh` scripts can be run
- Only one media scan runs at a time (409 otherwise)

### Changed
- Versioned database migrations (`backend/src/db/migrations`, `scripts/migrate-db.sh`) replace inline SQL in `deploy.sh`
- Service links come from `SERVICES_DOMAIN`, sudoers file is a template (`NEXUS_USER`)
- Admin-only pages hidden from the sidebar for regular users

### Added
- Full-stack server control panel with React + Node.js + PostgreSQL
- JWT authentication with bcrypt hashing and refresh tokens
- Real-time system stats (CPU, RAM, disk, temperature) via WebSocket
- Complete file manager: browse, edit, upload, download, rename, delete
- Integrated terminal (xterm.js + node-pty via WebSocket)
- Services management: start/stop/restart systemd services with logs
- Scripts runner with SSE streaming output
- Media library: films, series, animes, manga/webtoon
- Automatic metadata fetching from TMDB, AniList, MangaDex
- Custom video player (Plyr) with resume, progress tracking, episode list
- Manga/webtoon reader: vertical scroll, page mode, RTL, zoom, chapters
- Dark/light theme with CSS variables
- Network info page
- Settings: profile, theme, password change
- CI/CD pipeline (GitHub Actions): lint → typecheck → tests → build → deploy
- PM2 ecosystem config
- Cloudflare Tunnel integration
- Complete PostgreSQL schema with triggers

### Security
- JWT + bcrypt authentication
- Rate limiting on all endpoints (stricter on auth)
- Helmet.js security headers
- CORS configuration
- Role-based access (admin/user)
- Sudoers config for safe service control

## [0.1.0] - 2026-04-21
- Initial project scaffolding
