# Nexus

> Self-hosted server control panel & media center — control everything from one place.

![License](https://img.shields.io/badge/license-MIT-blue)
![Node](https://img.shields.io/badge/node-%3E%3D22.19-green)
![TypeScript](https://img.shields.io/badge/TypeScript-6.0-blue)
![CI](https://github.com/AlibayPatelHoussen/nexus/actions/workflows/ci.yml/badge.svg)

## Features

- **Full server control** — files, services, terminal, network, users
- **Media center** — films, series, animes, manga/webtoon with metadata from TMDB & AniList; episodes watched per account (by the player, or « Marquer comme vu » on one episode, up to one, a season or a selection), the play button goes on from there
- **Custom video player** — resume, favorites, history; plays every format in the browser (MKV, AVI, HEVC… converted on the fly with ffmpeg, like Jellyfin)
- **Manga/Webtoon reader** — vertical scroll & page mode; **reading progress** per account (page reached, chapters « Lu », « Continuer · Chapitre N » opens where you stopped; « Marquer comme lu » on one chapter, up to one, or a selection); on a phone, two fingers zoom and a double tap zooms back out (double click on desktop); **offline**: a manga's « Hors ligne » switch (off by default) keeps the next chapters on the phone (5, 10, 25 or all) to read them without a connection, the chapters read leave on their own; ↓ on a chapter keeps that one until removed
- **Jarvis assistant** — chat (voice too) with the local AI assistant running on the server ([jarvis-backend](https://github.com/AlibayPatelHoussen/jarvis-backend)), relayed by Nexus
- **Real-time stats** — CPU, RAM, disk, temperature via WebSocket
- **Terminal** — the server's shell in the browser, kept when you leave the page; on a phone too: one finger scrolls, a long press selects (handles, « Copier · Coller »), and the keys its keyboard lacks (Esc, Tab, Ctrl+C, arrows…) are above it
- **Names for Jellyfin** — new downloads renamed as they finish (`Titre (Année) [tmdbid-N]/Season 01/Titre S01E01.mkv`), the library already there after a preview, undo; Nexus keeps progress and favourites
- **Transferts** — *Aperçu › Transferts* (admins): send a file from the iPhone, download it on the computer (and back); it arrives live with a notification, erased after 7 days. *Fichiers*: upload progress with « Annuler », drag & drop, folders and selections downloaded as a .zip
- **Backups** — every night and before each update that changes the database (database + settings), optionally sent encrypted to your Google Drive (`sudo bash scripts/backup.sh drive`); and a copy of the **whole server** every night to rebuild it on a new machine (`sudo bash scripts/backup.sh serveur`, `scripts/restaurer-serveur.sh`)
- **On television** — an app for Roku TV, one for Google TV / Android TV and one for LG / Samsung ([`app-tv/`](app-tv/README.md)): the media and the IPTV, made for a remote control. From *Réglages › Télévision › Installer l'app sur une télévision…*: Nexus puts it on a Roku itself; a Google TV takes it at a short address; an LG or a Samsung opens it in « Media Station X », a free app of their stores. New versions with one button on the television, or by themselves on an LG and a Samsung. A television signs in with a code accepted on the phone (*Réglages › Télévision*, or its QR code), never with a password, and opens nothing else of Nexus
- **Dark/Light theme**
- **JWT authentication** with bcrypt hashing
- **Accounts** — admins have everything; « user » accounts get the media, manga, their own downloads (automatic ones too), their settings and the storage (no Jarvis, services, files, terminal). Admins create user accounts in *Réglages › Utilisateurs* (a name and a password, the e-mail is optional), optionally for a limited time (1 month, 6 months, 1 year or any date), and give one a new password when it is forgotten; admin accounts are only made and deleted in the terminal (`bash scripts/create-admin.sh`, `bash scripts/delete-account.sh`)
- **Connected devices** — every sign-in is recorded (device, IP, approximate place from Cloudflare), refused ones too; *Réglages › Appareils connectés* signs a device out at once; a new device notifies the admins. A new password signs the account's other devices out (session version)
- **Double authentication** — for the accounts that switch it on (*Réglages › Double authentification*): after the password, a code from an authenticator app (the iPhone's Passwords, Google Authenticator, 1Password…), and eight recovery codes for the day the phone is lost
- **Rate limiting** on login and API

## Stack

| Layer     | Tech |
|-----------|------|
| Frontend  | React 19, Vite, TypeScript, Tailwind CSS 4, Zustand, React Query |
| Backend   | Node.js, Express, TypeScript, Socket.io |
| Database  | PostgreSQL 16 |
| Auth      | JWT + bcrypt |
| Icons     | Lucide React |
| Player    | Own player (HTML5 video, hls.js, ffmpeg on the server) |
| CI/CD     | GitHub Actions |

## Getting Started

### Prerequisites

- Node.js >= 22.19 (26 LTS on the server and in the CI)
- PostgreSQL >= 16
- npm >= 10

### Installation

```bash
# Clone the repo
git clone https://github.com/AlibayPatelHoussen/nexus.git
cd nexus

# Install all dependencies (root + workspaces)
npm install

# Setup environment
cp backend/.env.example backend/.env
# Edit backend/.env with your values

# Setup database (creates the schema, then applies pending migrations)
createdb nexus
npm run db:migrate --workspace=backend

# Start development
npm run dev
```

Frontend: http://localhost:5173  
Backend API: http://localhost:3001

### Environment Variables

See [`backend/.env.example`](backend/.env.example) for all required variables.

Key variables:
- `JWT_SECRET` — minimum 64 characters, random string (`JWT_REFRESH_SECRET` recommended too)
- `FILMS_PATH`, `SERIES_PATH`, `ANIMES_PATH`, `MANGA_PATH`, `YOUTUBE_PATH` — the library folders: non-admin users can only read files inside them
- `TMDB_API_KEY` — get one free at [themoviedb.org](https://www.themoviedb.org/settings/api)
- `DB_*` — PostgreSQL connection details

## Project Structure

```
nexus/
├── frontend/               # React + Vite app
│   └── src/
│       ├── components/     # Reusable UI components
│       ├── pages/          # Page components
│       ├── hooks/          # Custom hooks
│       ├── stores/         # Zustand stores
│       ├── services/       # API calls
│       └── types/          # TypeScript types
│
├── backend/                # Express API
│   └── src/
│       ├── routes/         # Express routers
│       ├── controllers/    # Route handlers
│       ├── middleware/     # Auth, error handling
│       ├── services/       # Business logic + DB queries
│       ├── db/             # schema.sql, migrations/, migrate.ts
│       └── utils/          # Logger, helpers
│
├── app-tv/                 # Nexus on television: design, API, the apps (roku/, android/, web/ for LG and Samsung)
│
└── .github/
    └── workflows/
        └── ci.yml          # CI/CD pipeline
```

## CI/CD

Every pull request and every push to `main` (`.github/workflows/ci.yml`):
1. **Lint & typecheck** — ESLint and TypeScript (strict) on the three workspaces (`backend`, `frontend`, `app-tv/web`)
2. **Tests** — Jest (backend, with PostgreSQL) + the Python downloaders' tests, Vitest (frontend, the LG / Samsung app)
3. **E2E** — `npm run e2e`: the production build on a throw-away database, real media files and fake
   metadata servers, driven by Playwright
4. **Google TV app** — when its files changed: its checks, its tests, then the app on a virtual Android TV against a real
   Nexus; on `main` it is kept in the release `tv-android`, where the servers take it
5. **Build** — the three workspaces

No deploy job: the server deploys itself once the CI of `main` is green (`scripts/auto-deploy.sh`, below).

### Automatic updates

Every Monday Dependabot (`.github/dependabot.yml`) proposes the new versions of the npm packages, of the Google TV app's
libraries and of the GitHub Actions, once they are a week old (security fixes at once). Patches and minor versions come in one pull request that **merges itself** once the
whole CI (E2E included) is green, then deploys like any change. A new major version (React, Tailwind,
Express…, which may need code changes) gets its own pull request and waits. yt-dlp updates itself on
the server (`services/ytdlp.ts`, and at each deploy).

## API Endpoints

```
POST   /api/auth/login                   ({ username, password[, code] }: { codeRequired: true } when the account has the double authentication)
POST   /api/auth/logout
POST   /api/auth/refresh
GET    /api/auth/two-factor              (this account's double authentication; POST …/setup, /enable, /disable, /recovery-codes)

POST   /api/auth/tv/code                (a television asks a code; POST …/poll until the phone accepted; the whole /api/tv: app-tv/API.md)
GET    /api/auth/tv                     (this account's televisions; DELETE …/:id; GET|POST …/code/:code on the phone)

GET    /api/system/stats
GET    /api/system/info

GET    /api/files?path=/
POST   /api/files/create
DELETE /api/files
PATCH  /api/files/rename
GET    /api/files/zip?dir=…[&name=…]   (stream token; a folder or chosen items as one .zip)

GET    /api/transfers                   (admins: Aperçu › Transferts)
POST   /api/transfers                   (multipart « files »)
GET    /api/transfers/:id/file          (stream token)
DELETE /api/transfers/:id
DELETE /api/transfers

GET    /api/media/films
GET    /api/media/series
GET    /api/media/animes
GET    /api/media/manga
GET    /api/media/:id
POST   /api/media/:id/episodes/watched   ({ episodeIds, watched }: séries / animes « Marquer comme vu / non vu »)
GET    /api/media/:id/reading            (this account's progress in a manga)
POST   /api/media/:id/reading            ({ chapterIds, read }: « Marquer comme lu / non lu »)
POST   /api/media/chapters/:id/reading   ({ page, total }: the reader, 0-based page)
POST   /api/media/scan                       (admins)

GET    /api/services
PATCH  /api/services/:name/toggle
GET    /api/services/:name/logs

GET    /api/terminal (WebSocket)

GET    /api/jarvis/status
GET    /api/jarvis/history
POST   /api/jarvis/chat          (Server-Sent Events)
POST   /api/jarvis/chat/confirm
GET    /api/jarvis/approvals
POST   /api/jarvis/approvals/:id
POST   /api/jarvis/clear
```

### Jarvis

Jarvis runs as its own service on the server (see the jarvis-backend repository,
`docs/SERVEUR.md`). Create its key for Nexus, then set it in `backend/.env`:

```bash
cd /opt/jarvis && sudo -u jarvis .venv/bin/python start.py cles ajouter nexus --role admin --confiance
```

```
JARVIS_URL=http://127.0.0.1:8765
JARVIS_API_KEY=jv_...
JARVIS_OWNER=houssen   # this Nexus account shares the memory of the Jarvis terminal
JARVIS_TOOLS_SECRET=…  # lets Jarvis download, scan the library, open IPTV channels
```

With `JARVIS_TOOLS_SECRET` set (and the same value as `JARVIS_HOST_SECRET` plus
`JARVIS_HOST_TOOLS_URL=http://127.0.0.1:3001/api/jarvis/tools` in Jarvis' `.env`),
Jarvis can act in Nexus: downloads, library report and scans, IPTV channels —
with the rights of the Nexus account it talks for. « Télécharge l'épisode 2 de One Piece »
is one call (`nexus_telecharger` with the title): Nexus finds the title itself — the
library first (the site its files came from, the episodes it already has), else the
download sites — and the season, the language, the site.

## Production Deployment

First install (Ubuntu): `bash scripts/setup-server.sh` (Node.js 26, PostgreSQL, `.env`, schema, admin user).
Node.js no longer maintained (the deploy says so): `sudo bash scripts/node-upgrade.sh` moves the server to
Node.js 26 (LTS) — NodeSource's packages, pm2 onto it, Nexus rebuilt and restarted; it runs as a service of its own,
so it goes on when Nexus (and a Terminal open in it) restarts — `sudo journalctl -u nexus-node-upgrade -f -o cat` follows it; `… node-upgrade.sh 24` for
another version, or to go back.

Every update:

```bash
cd /opt/nexus && bash scripts/deploy.sh
```

`deploy.sh` pulls `main`, installs dependencies, builds backend **and** frontend,
applies database migrations, restarts PM2 and then **checks that the backend
answering on the port is the new build**. It must end with
`✅ Deployment complete! Backend <commit> is running…`; otherwise it prints why
(old process still holding the port, migration error…) and what to run.

**Whatever fails, the server goes back to the version in place**, kept aside during the update: packages, build
or migration → Nexus is not even restarted; a new version that does not answer → the previous one is started
again. The database is not taken back (a migration never breaks the version before it; a backup is made before it
when the backups are installed).

### Automatic deployment (recommended)

```bash
cd /opt/nexus && sudo bash scripts/auto-deploy.sh install
```

As soon as the CI of `main` is green, GitHub calls Nexus
(`/api/deploy/webhook`, signed with `DEPLOY_WEBHOOK_SECRET`) and the server
deploys right away (systemd unit `nexus-auto-deploy.path`, outside Nexus since
deploying restarts it). `install` creates the secret and prints the webhook to
add once on GitHub (*Settings → Webhooks*, event **Workflow runs**). A check every
10 minutes is the safety net (missed webhook, Wi-Fi down). Red CI → not deployed;
a step that fails is retried 3 times then left alone (the running version
keeps working), a version that does not start is not tried again: the next commit is deployed; commits merged during a deployment are deployed right after.
A file changed on the server never holds an update back: it is copied to `logs/local-changes/<date>/`, then replaced by
GitHub's version. The admins get a notification for it, and for an update that could not be installed.
`bash scripts/auto-deploy.sh status` shows the running version, GitHub's, the
last webhook and the last deployments (log: `logs/auto-deploy.log`).

**Private repository:** the server then needs a read-only token to pull `main`
and read the CI result. Create a fine-grained token on GitHub (*Settings →
Developer settings → Fine-grained tokens*, this repository only, permissions
**Contents** and **Checks** read-only), then run
`sudo bash scripts/auto-deploy.sh set-token` (it checks the token right away).
The token is kept in `/etc/default/nexus-auto-deploy` (root and the Nexus user
only) and given to git through environment variables, never on a command line
nor in `.git/config`. Save it **before** making the repository private, and
again when it expires.

### Wi-Fi watchdog (USB dongle)

`sudo bash scripts/wifi-watchdog.sh install` repairs a USB Wi-Fi dongle that
stops working (service restart → interface down/up → USB replug).

The UI also shows a warning banner when the backend does not run the same build
as the interface, and *Paramètres → Version* displays both versions.

Expose the app (backend serving the built frontend) via Cloudflare Tunnel:
```
nexus.houssen-serveur.com → localhost:3001
```
To see the city of each sign-in (not only the country) in *Réglages › Appareils connectés*,
turn on **Add visitor location headers** once in the Cloudflare dashboard (*Rules → Settings →
Managed Transforms*). Nexus only trusts those headers when the request comes through the
tunnel (from the same machine).

### VPN for the IPTV only

To watch another country's channels, the IPTV (streams, checks, guide, YouTube / Twitch
lives) can leave through a WireGuard VPN while the rest of Nexus keeps the normal
connection. With the WireGuard file of your provider (Mullvad, Proton VPN…):
```
sudo bash scripts/iptv-vpn.sh install /path/to/provider.conf   # changing country: install again
bash scripts/iptv-vpn.sh status
sudo bash scripts/iptv-vpn.sh uninstall
```
It installs wireproxy (WireGuard in user space, pinned version checked by SHA-256, no
change to the server's routes) as `nexus-iptv-vpn.service`, a local HTTP proxy on
127.0.0.1:25345, and sets `IPTV_PROXY` in `backend/.env`. If the VPN is down, the IPTV
stops instead of going out directly. *IPTV › Paramètres › VPN* shows its state, exit country and IP,
and « Utiliser le VPN » switches it off and on again without the terminal.

### The IPTV at its own address

Accounts made in *Réglages › Utilisateurs* open « Médias + IPTV », « Médias » or « IPTV
seulement » (changed at once on the account's sheet). For the IPTV, add a second public
hostname to the **same** tunnel and service as Nexus:
```
iptv.houssen-serveur.com → localhost:3001
```
then enter it in *IPTV › Paramètres › Adresse de l’IPTV*. At that address Nexus shows the IPTV
only; « IPTV seulement » accounts are sent there to sign in.

The two admin account scripts below are kept **on the server only**: they are out of Git
(`.gitignore`), `deploy.sh` keeps them in place and the nightly backup saves them.
Admin accounts: `bash scripts/create-admin.sh` (asks the name, e-mail and password; on an
existing account it resets the password and signs it out everywhere). Delete an account
(admin or user): `bash scripts/delete-account.sh <name>` (asks to type the name again; never
the last admin).

### Mes chaînes (IPTV)

*IPTV › Paramètres › Mes chaînes* (admins) adds channels with their stream link (.m3u8), one by
one or several at once from an M3U list (pasted or a file). They show like the other channels,
first in their country. The links stay in this server's database (never on GitHub, never sent to
a browser: only their host is shown) and play through Nexus' relay (and the IPTV VPN).

### Names for Jellyfin

*Réglages › Bibliothèque › Noms pour Jellyfin* (admins): films → `Titre (Année) [tmdbid-N]/Titre (Année).mkv`,
séries / animes → `Titre (Année) [tmdbid-N]/Season 01/Titre S01E01.mkv`. New downloads are renamed as they
finish (switch, on by default); *Renommer la bibliothèque* previews then renames what is already there;
every batch can be undone. Nexus follows the files (progress, favourites kept). API: `/api/library/rename`
(`GET /plan`, `POST /apply`, `GET /history`, `POST /undo/:batch`, `GET|PUT /settings`).

### Mangas offline

On a manga's page, *Chapitres › Hors ligne* (off by default): the PWA keeps the next chapters from
the one being read (5, 10, 25 or all) in Cache Storage, and the service worker (`frontend/public/sw.js`)
keeps the app itself (the files listed in `app-files.json`, written at each build) — only while at
least one manga is kept. Without a connection the app opens and those chapters read; chapters read
leave the device, and everything leaves when the switch (or the account) is turned off. HTTPS only
(the Cloudflare address), like the notifications.

### Transferts (between devices)

*Aperçu › Transferts* (admins): a file sent from one device (iPhone, computer…) shows at once on
the account's other devices, to download there. Files are kept in `transfers/` of the
installation (`TRANSFERS_DIR` in `backend/.env` to put them on another disk), out of Git and of
the backups, and erased after 7 days (`TRANSFERS_KEEP_DAYS`, 1 to 90). 20 GB per file; refused
when the disk would have less than 2 GB left.

### Automatic backups

Every night, and before each update that changes the database, the database (accounts, library,
lists, history, IPTV) and the settings (`backend/.env`, the Web Push keys) are saved to
`/var/backups/nexus` (root only, the last 14 kept). The media files are not copied: keep them on a
second disk.
```
sudo bash scripts/backup.sh install      # timer + a first backup now
sudo bash scripts/backup.sh status       # last backups, next run, Google Drive
sudo bash scripts/backup.sh restore /var/backups/nexus/nexus-db-….dump   # asks to type RESTAURER
```
`/etc/default/nexus-backup`: `KEEP=30`, `COPY_TO=/mnt/disque2/nexus-backups` (a copy on another disk).

**Google Drive** — each backup can also go to your Google Drive, encrypted before it leaves (gpg,
AES-256, with a passphrase you choose), into a folder « Sauvegardes Nexus », the last 14 kept there:
```
sudo bash scripts/backup.sh drive        # once: connect the Google account, choose the passphrase
sudo bash scripts/backup.sh drive get    # the newest backup from Drive (or « drive get 2026-11-20 »)
sudo bash scripts/backup.sh drive off    # stop sending (what is on Drive stays)
```
`drive` works from Nexus' own Terminal page, even on the iPhone: it shows a Google link to open on
any device (in Nexus' Terminal: the « Ouvrir accounts.google.com » button at the bottom — the link is
too long to be tapped there); after allowing « rclone », the browser lands on a page that does not
open (`127.0.0.1:53682/?state=…`) — copy that address and paste it into the terminal (« … › Coller »). rclone (installed if missing)
only gets the `drive.file` access: it sees the files it created, never the rest of the Drive. Its
connection and the passphrase stay in `/etc/nexus-backup` (root only). **Keep the passphrase**
(password manager): without it the backups on Drive cannot be opened. A new server: install Nexus,
`drive` (it asks the passphrase of the backups already there), `drive get`, then `restore` and
`tar -xzf nexus-settings-….tar.gz -C <installation>` for the settings.

**The whole server** — to rebuild it on a new machine if it is lost, not only Nexus:
```
sudo bash scripts/backup.sh serveur      # once (after « drive »): every night, a copy of the whole server
sudo bash scripts/backup.sh serveur maintenant   # one now, in the background (follow it with « status »)
sudo bash scripts/backup.sh serveur off   # stop (the copies on Drive stay)
```
Every night (after the backup above), [restic](https://restic.net) copies everything needed to rebuild the
server: `/etc` (settings, services, Cloudflare Tunnel, sudo…), the
accounts' folders, `/root`, `/opt` (Nexus with its `.env`, Jarvis…), `/srv`, `/usr/local`, `/var` (its useful
part), `/media/scripts`, every database (`pg_dumpall`), and a description: installed packages, services
switched on, disks, global npm tools, the list of the media files. Encrypted with the same passphrase; only
what changed is sent after the first time; 7 daily, 4 weekly and 6 monthly copies kept. Not copied: what
the system and its packages give back (`/usr`, `/boot`…), caches, `node_modules` and Python venvs (rebuilt),
the media files themselves (their list only) and any file over 1 GB (listed; `SERVER_MAX_FILE`).
The copy is made **on the server first** (`/var/backups/nexus-server/depot`, `SERVER_REPO` for another
disk; 5 GB always left free, `SERVER_MIN_FREE`), then sent to « Sauvegardes Nexus/serveur » on Drive, at most
4 hours a night (`SERVER_SEND_HOURS`): on a slow connection the rest goes the next night, from where it
stopped, and the copy on Drive is always whole (the data first, the snapshot last). `status` shows both,
the progress while it runs, and why the last one failed; the details are in
`/var/backups/nexus/serveur-dernier.log`. `restaurer-serveur.sh` and `LISEZ-MOI.txt` are put next to it on Drive. On a new Ubuntu:
`sudo bash restaurer-serveur.sh` — Google Drive, passphrase, then (after « RESTAURER ») the apt sources and
packages, the accounts (same ids and passwords), the files, the owners, the databases, Nexus rebuilt and
started by pm2, venvs / node_modules rebuilt, the services switched on, the disks still there mounted
again, the server's name; what could not be done is listed. Then `sudo reboot`.

### Security

- Secrets only in `backend/.env` (never committed: `.gitignore` covers every `.env` copy; only
  `.env.example` is tracked). Nexus refuses to start without `JWT_SECRET`.
- Passwords: bcrypt (12 rounds), 8 to 72 characters with upper case, lower case and a digit,
  checked by the interface and the server. Sign-in: 10 failed attempts per IP per 15 minutes;
  an unknown name and a wrong password get the same answer, in the same time.
- Sessions: access tokens of 15 minutes (an hour at most, whatever `JWT_EXPIRES_IN` says), device
  sessions of 30 days at most, revocable (*Réglages › Appareils connectés*), all signed out by a new password.
- Password forgotten: an admin chooses another one in *Réglages › Utilisateurs* (« user » accounts; the account keeps its data
  and its double authentication), or `bash scripts/create-admin.sh` on the server with the same name (admin accounts).
- Double authentication, optional, per account (TOTP, RFC 6238): each code serves once, 5 wrong ones stop
  the codes for 15 minutes, the app's key is encrypted in the database (with `JWT_SECRET`), the recovery codes hashed.
  Switching it on signs the account's other devices out; a right password without the code is in the sign-in journal.
  Phone and recovery codes lost: an admin switches it off in *Réglages › Utilisateurs* (« user » accounts), or
  `bash scripts/two-factor-off.sh <name>` on the server (any account).
- Every right is checked by the server (admin, media, IPTV); errors never show internal details
  in production; request bodies are limited (1 MB, 10 MB for the file editor, 5 GB per uploaded
  file, 20 GB per transfer); the deploy webhook is signed (HMAC SHA-256), Jarvis uses a shared secret.
- HTTPS: Cloudflare Tunnel; a visitor arriving over http is redirected, then HSTS keeps browsers
  on https (the local network keeps http for TVs). Only the tunnel on this machine may give the
  visitor's address (rate limits, sign-in journal).
- File manager (admins): secrets (`.env`, SSH / VPN keys, Nexus' keys, `/etc/shadow`…) are never
  read, sent or changed from the browser, even through a link; the Nexus folder (code, `.git`,
  `.gitignore`) is read-only there. They are managed in the terminal.

### Troubleshooting
| Symptom | Fix |
|---|---|
| Banner "Le serveur n'est pas à jour" / player "Lecture impossible (backend pas à jour)" | re-run `bash scripts/deploy.sh` and read its last lines |
| Log `Port 3001 is already in use` | an old process holds the port: `sudo fuser -k 3001/tcp && pm2 restart nexus-backend` |
| Orange "Clé TMDB absente" notice, no posters | set `TMDB_API_KEY` in `backend/.env`, redeploy, then scan |
| MKV/AVI/HEVC videos do not play | the server converts them with ffmpeg: check `ffmpeg -version` (install with `sudo apt-get install -y ffmpeg`) |

## Testing

```bash
npm test          # backend (Jest) + frontend (Vitest) unit/integration tests
npm run e2e       # end-to-end tests on the production build (see e2e/README.md)
```

## License

[MIT](LICENSE)
