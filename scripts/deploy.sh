#!/bin/bash
# ═══════════════════════════════════════════════════════
# Nexus — Deployment Script
# Usage: bash scripts/deploy.sh
#
# The version in place is kept aside during the update: whatever fails (packages, build,
# migration, a new version that does not answer), the server goes back to it.
# Exit code: 0 = the new version runs, 1 = a step failed before the restart, 3 = the new
# version did not answer (trying again would only stop Nexus again).
# ═══════════════════════════════════════════════════════

set -e

NEXUS_DIR="${NEXUS_DIR:-/opt/nexus}"
LOG_DIR="$NEXUS_DIR/logs"
KEPT="$NEXUS_DIR/.previous"   # the version in place, during an update only (out of Git)
KEEP="node_modules backend/node_modules frontend/node_modules app-tv/web/node_modules backend/dist frontend/dist app-tv/web/dist"
STEP=start                    # start → updating (code, packages, build) → restarted → done

# ── The version answering on Nexus' port ─────────────
read_port() { PORT=$(grep -E '^PORT=' backend/.env 2>/dev/null | cut -d= -f2 | tr -d '[:space:]') || true; PORT=${PORT:-3001}; }
running_commit() { curl -s --max-time 5 "http://localhost:$PORT/api/health" | sed -n 's/.*"commit":"\([^"]*\)".*/\1/p' || true; }

# The version $1 answers, and still does a few seconds later (not one that starts then stops)
answers() {
  RUNNING=""
  for _ in $(seq 1 "${HEALTH_TRIES:-40}"); do
    RUNNING=$(running_commit)
    if [ "$RUNNING" = "$1" ]; then
      sleep "${HEALTH_SETTLE:-5}"
      RUNNING=$(running_commit)
      [ "$RUNNING" = "$1" ] && return 0
    fi
    sleep 1
  done
  return 1
}

restart_nexus() {
  # Kill any orphan process on the port before starting
  fuser -k "$PORT/tcp" 2>/dev/null || sudo -n fuser -k "$PORT/tcp" 2>/dev/null || true
  sleep 1
  pm2 delete nexus-backend 2>/dev/null || true
  pm2 start ecosystem.config.cjs --env production
}

# ── Files changed on this server ─────────────────────
# GitHub's main always wins (the owner's choice): a file changed here never holds an update back. It is
# copied to logs/local-changes/<date>/ first, and the admins get a notification (backend: services/deployNotices.ts)
set_aside() {
  local dest="logs/local-changes/$(date +%F_%H-%M-%S)" f files=()
  while IFS= read -r -d '' f; do files+=("$f"); done < <(git diff -z --name-only --no-renames HEAD)
  # Files made here that the update brings too: git would refuse to replace them
  while IFS= read -r -d '' f; do
    [ ! -f "$f" ] || git ls-files --error-unmatch -- "$f" >/dev/null 2>&1 || files+=("$f")
  done < <(git diff -z --name-only --no-renames --diff-filter=A HEAD origin/main)
  [ "${#files[@]}" -gt 0 ] || return 0
  (umask 077; mkdir -p "$dest")
  for f in "${files[@]}"; do
    [ -e "$f" ] || [ -L "$f" ] || continue      # deleted here: comes back
    mkdir -p "$dest/$(dirname "$f")"
    cp -a "$f" "$dest/$f"
  done
  # Only once every copy is made (set -e)
  for f in "${files[@]}"; do git ls-files --error-unmatch -- "$f" >/dev/null 2>&1 || rm -f "$f"; done
  git reset -q --hard HEAD
  echo "📁 Changed on this server, replaced by GitHub's version (copies in $dest):"
  printf '   %s\n' "${files[@]}"
  printf 'kept\t%s\t%s\n' "$dest" "$(printf '%s\n' "${files[@]}" | tr '\t' ' ' | paste -sd, -)" >> logs/.deploy-notices
}

# ── Back to the version in place ─────────────────────
# (the database keeps its new columns: a migration never breaks the version before it, see
#  backend/src/db/migrations/README.md)
go_back() {
  echo ""
  echo "↩️  Going back to the version in place (${PREVIOUS:0:12})..."
  local d
  # (the new version may be starting over and over)
  [ "$STEP" != restarted ] || pm2 delete nexus-backend >/dev/null 2>&1
  if [ -e "$KEPT/complete" ]; then
    rm -f "$KEPT/complete"
    for d in $KEEP; do
      rm -rf "${NEXUS_DIR:?}/$d"
      [ ! -e "$KEPT/$d" ] || mv "$KEPT/$d" "$NEXUS_DIR/$d" || return 1
    done
  fi
  # The code too: the automatic deployment sees that this version is still to be deployed.
  # Never when the server has commits of its own, which GitHub does not have
  git checkout -- package-lock.json 2>/dev/null || true
  if git merge-base --is-ancestor HEAD origin/main 2>/dev/null; then git reset -q --hard "$PREVIOUS" || return 1
  else echo "⚠️  Local commits kept: the code stays on $(git rev-parse --short HEAD)"; fi
  rm -rf "$KEPT"
  if [ "$STEP" = restarted ]; then
    restart_nexus && pm2 save || return 1
    local built; built=$(sed -n 's/.*"commit": *"\([^"]*\)".*/\1/p' backend/dist/build-info.json 2>/dev/null)
    if ! answers "$built"; then
      echo "❌ The previous version does not answer either: pm2 logs nexus-backend --lines 50"
      return 1
    fi
  fi
}

finish() {
  local rc=$?
  trap - EXIT INT TERM
  [ "$STEP" != start ] && [ "$STEP" != done ] || exit "$rc"
  # (3 is only for a version that did not answer; 130, 143: stopped from outside)
  if [ "$rc" -lt 128 ]; then [ "$STEP" = restarted ] && rc=3 || rc=1; fi
  set +e
  if go_back; then
    if [ "$STEP" = restarted ]; then echo "✅ La version précédente (${PREVIOUS:0:12}) tourne de nouveau. La nouvelle n'a pas démarré : voir ci-dessus."
    else echo "❌ Mise à jour interrompue : Nexus n'a pas été redémarré et reste sur la version en place. Corrige l'erreur ci-dessus puis relance."; fi
  else
    echo "❌ Le retour à la version précédente a échoué : Nexus est peut-être arrêté. Voir ci-dessus."
  fi
  exit "$rc"
}
trap finish EXIT
trap 'echo "❌ Step failed (deploy.sh, line $LINENO)"' ERR
trap 'exit 130' INT
trap 'exit 143' TERM

echo "🚀 Nexus deployment starting..."

# ── Create dirs ──────────────────────────────────────
mkdir -p "$LOG_DIR"

# ── Pull latest code ─────────────────────────────────
cd "$NEXUS_DIR"
read_port
# The version in place: the one built here (HEAD may be ahead after a « git pull » by hand)
PREVIOUS=${NEXUS_DEPLOY_FROM:-}
if [ -z "$PREVIOUS" ]; then
  # (an update cut short, by a power failure for instance, left its copy: that is the version that worked)
  built=backend/dist/build-info.json
  [ ! -e "$KEPT/complete" ] || built="$KEPT/$built"
  PREVIOUS=$(sed -n 's/.*"commit": *"\([0-9a-f]*\)".*/\1/p' "$built" 2>/dev/null || true)
  PREVIOUS=$(git rev-parse -q --verify "${PREVIOUS:-none}^{commit}" 2>/dev/null || git rev-parse HEAD)
  git merge-base --is-ancestor "$PREVIOUS" HEAD || PREVIOUS=$(git rev-parse HEAD)
fi
# (this script run again by the one before the update: the code has already changed)
[ -z "${NEXUS_DEPLOY_REEXEC:-}" ] || STEP=updating
# npm may rewrite package-lock.json on the server (older deploys ran
# "npm prune"): it is generated, never edited by hand → restore it first
git checkout -- package-lock.json 2>/dev/null || true
if ! getent hosts github.com >/dev/null 2>&1; then
  echo "❌ The server cannot reach github.com: no Internet (Wi-Fi dongle down?) or DNS problem."
  echo "   Wi-Fi watchdog (repairs the USB dongle by itself): sudo bash scripts/wifi-watchdog.sh install"
  echo "   Its state / last repairs:                          sudo bash scripts/wifi-watchdog.sh status"
  exit 1
fi
# Private repository: the token saved by « sudo bash scripts/auto-deploy.sh set-token »
# shellcheck source=scripts/github-auth.sh
. "$NEXUS_DIR/scripts/github-auth.sh"
before=$(git rev-parse HEAD)
if ! git fetch -q origin main; then
  echo "❌ git cannot read the repository on GitHub."
  echo "   Private repository? Save a read-only token: sudo bash scripts/auto-deploy.sh set-token"
  exit 1
fi
set_aside
STEP=updating
git pull --ff-only origin main
# git replaces deploy.sh by a new file: bash would go on reading the OLD one, so the new
# steps of this very update (e.g. installing deno) would only run at the next deploy.
# If the script changed, run the new one (once: the pull is then a no-op).
if [ -z "${NEXUS_DEPLOY_REEXEC:-}" ] && ! git diff --quiet "$before" HEAD -- scripts/deploy.sh; then
  echo "🔁 deploy.sh was updated: running the new version"
  export NEXUS_DEPLOY_REEXEC=1 NEXUS_DEPLOY_FROM="$PREVIOUS"
  exec bash "$NEXUS_DIR/scripts/deploy.sh" "$@"
fi

# ── Admin account scripts: on this server only, out of Git (.gitignore) ──
# The update that took them out of the repository removed them here too: put them back
# from the last commit that had them (once; Git leaves them alone afterwards)
for f in scripts/create-admin.sh scripts/delete-account.sh; do
  [ -e "$f" ] && continue
  src=""
  if git cat-file -e "ORIG_HEAD:$f" 2>/dev/null; then
    src=ORIG_HEAD
  else
    gone=$(git log --diff-filter=D -1 --format=%H -- "$f" 2>/dev/null || true)
    if [ -n "$gone" ] && git cat-file -e "$gone^:$f" 2>/dev/null; then src="$gone^"; fi
  fi
  if [ -n "$src" ] && git show "$src:$f" > "$f.tmp"; then
    mv "$f.tmp" "$f"; chmod 750 "$f"
    echo "🔒 $f kept on this server (out of Git from now on)"
  else
    rm -f "$f.tmp"
    echo "⚠️  $f is missing: copy it back from a backup of the server"
  fi
done

# ── ffmpeg is needed to convert videos the browser cannot read ──
if ! command -v ffmpeg &> /dev/null || ! command -v ffprobe &> /dev/null; then
  echo "⚠️  ffmpeg is not installed: MKV/AVI/HEVC videos will not play in the browser."
  echo "   Install it with: sudo apt-get install -y ffmpeg   (then re-run this script)"
fi

# ── poppler-utils turns PDF manga pages into light images on the server ──
if ! command -v pdftoppm &> /dev/null; then
  echo "📦 Installing poppler-utils (fast PDF manga pages)..."
  if ! sudo -n apt-get install -y poppler-utils; then
    echo "⚠️  poppler-utils could not be installed: PDF chapters will be drawn by the phone (slower)."
    echo "   Install it with: sudo apt-get install -y poppler-utils"
  fi
fi

# ── aria2 downloads the torrents of downloaders/oxtorrent.py and torrent911.py ──
if ! command -v aria2c &> /dev/null; then
  echo "📦 Installing aria2 (OxTorrent / Torrent911 downloads)..."
  if ! sudo -n apt-get install -y aria2; then
    echo "⚠️  aria2 could not be installed: OxTorrent / Torrent911 downloads will fail."
    echo "   Install it with: sudo apt-get install -y aria2"
  fi
fi

# ── guessit reads OxTorrent release names (oxtorrent.py falls back to its own rules without it) ──
if ! python3 -c "import guessit" &> /dev/null; then
  echo "📦 Installing python3-guessit (OxTorrent release names)..."
  sudo -n apt-get install -y python3-guessit || echo "⚠️  python3-guessit could not be installed: oxtorrent.py uses its own rules."
fi

# ── numpy: fusion.py compares the sounds of two versions of a film or an episode, and makes them one file ──
if ! python3 -c "import numpy" &> /dev/null; then
  echo "📦 Installing python3-numpy (VF and VOSTFR in one file)..."
  if ! sudo -n apt-get install -y python3-numpy \
     && ! python3 -m pip install --user --quiet --break-system-packages numpy 2>/dev/null \
     && ! python3 -m pip install --user --quiet numpy; then
    echo "⚠️  numpy could not be installed: the languages of a film or an episode stay in files of their own."
    echo "   Install it with: sudo apt-get install -y python3-numpy"
  fi
fi

# ── scanmanga.py (scan-manga.com): the Python packages, and Xvfb, the screen in memory its Chrome needs ──
if ! python3 -c "import nodriver, curl_cffi, bs4" &> /dev/null; then
  echo "📦 Installing nodriver, curl_cffi, beautifulsoup4 (scan-manga)..."
  if ! python3 -m pip install --user --quiet --break-system-packages nodriver curl_cffi beautifulsoup4 2>/dev/null \
     && ! python3 -m pip install --user --quiet nodriver curl_cffi beautifulsoup4; then
    echo "⚠️  They could not be installed: scan-manga will not answer in the searches."
    echo "   Install them with: python3 -m pip install --user --break-system-packages nodriver curl_cffi beautifulsoup4"
  fi
fi
if ! command -v Xvfb &> /dev/null; then
  echo "📦 Installing Xvfb (scan-manga)..."
  sudo -n apt-get install -y xvfb || echo "⚠️  Xvfb could not be installed: scan-manga will not answer. Install it with: sudo apt-get install -y xvfb"
fi

# ── yt-dlp: YouTube changes often, an old yt-dlp gets « HTTP Error 403 » ──
# « [default,deno] » also installs yt-dlp-ejs and deno (the JavaScript runtime yt-dlp uses by
# default for YouTube's checks)
echo "📦 Updating yt-dlp (YouTube downloads)..."
if ! python3 -m pip install --user --upgrade --quiet --break-system-packages "yt-dlp[default,deno]" 2>/dev/null \
   && ! python3 -m pip install --user --upgrade --quiet "yt-dlp[default,deno]"; then
  echo "⚠️  yt-dlp could not be updated: YouTube downloads may fail (HTTP 403)."
  echo "   Update it with: python3 -m pip install --user -U --break-system-packages 'yt-dlp[default,deno]'"
fi

# ── Node.js no longer maintained (no more security fixes): say how to move on ──
node_major=$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/')
if [ -n "$node_major" ] && [ "$node_major" -lt 22 ]; then
  echo "⚠️  Node.js $(node -v) no longer gets security fixes. To move to Node.js 26 (LTS):"
  echo "     sudo bash scripts/node-upgrade.sh"
fi

# ── Keep the version in place aside ──────────────────
# Packages: hard links (at once, no room taken; npm replaces files, never writes into them).
# Builds: real copies (tsc writes into the files that are there)
if [ ! -e "$KEPT/complete" ]; then
  rm -rf "$KEPT"
  for d in $KEEP; do
    [ -e "$d" ] || continue
    mkdir -p "$KEPT/$(dirname "$d")"
    case $d in
      *node_modules) cp -al "$d" "$KEPT/$d" 2>/dev/null || { rm -rf "${KEPT:?}/$d"; cp -a "$d" "$KEPT/$d"; } ;;
      *) cp -a "$d" "$KEPT/$d" ;;
    esac
  done
  touch "$KEPT/complete"
fi

# ── Install dependencies (including devDeps for build) ─
echo "📦 Installing dependencies..."
npm ci --include=dev

# ── Build backend ────────────────────────────────────
echo "🔨 Building backend..."
npm run build --workspace=backend

# ── Build frontend ───────────────────────────────────
echo "🎨 Building frontend..."
npm run build --workspace=frontend

# ── Build the page of the LG and Samsung televisions ─
echo "📺 Building the page of the televisions..."
npm run build --workspace=app-tv/web

# ── Nightly backups (scripts/backup.sh install): their installed copy follows this version ──
if [ -x /usr/local/sbin/nexus-backup ] && ! cmp -s scripts/backup.sh /usr/local/sbin/nexus-backup \
   && sudo -n true 2>/dev/null; then
  sudo -n install -m 755 scripts/backup.sh /usr/local/sbin/nexus-backup && echo "💾 Backup script updated"
fi

# ── Logs: a file a day, 7 kept, compressed (logrotate; scripts/logrotate.conf) ──
if [ -d /etc/logrotate.d ]; then
  ROTATE_CONF="$(sed -e "s|@LOG_DIR@|$LOG_DIR|g" -e "s|@PM2_HOME@|${PM2_HOME:-$HOME/.pm2}|g" \
                     -e "s|@USER@|$(id -un)|g" -e "s|@GROUP@|$(id -gn)|g" scripts/logrotate.conf)"
  if [ "$(cat /etc/logrotate.d/nexus 2>/dev/null)" != "$ROTATE_CONF" ]; then
    if sudo -n true 2>/dev/null \
       && printf '%s\n' "$ROTATE_CONF" | sudo -n tee /etc/logrotate.d/nexus >/dev/null \
       && sudo -n chmod 644 /etc/logrotate.d/nexus; then
      echo "🗞️  Log rotation set (7 days, compressed): /etc/logrotate.d/nexus"
    else
      printf '%s\n' "$ROTATE_CONF" > "$LOG_DIR/nexus.logrotate"
      echo "⚠️  The logs in $LOG_DIR are not rotated yet. Once:  sudo install -m 644 $LOG_DIR/nexus.logrotate /etc/logrotate.d/nexus"
    fi
  fi
fi

# ── The server's screen on / off from Réglages › Serveur (a root unit: scripts/server-screen.sh) ──
# (installed again when a part is missing: the « kept off » timer came after the first version)
if [ -d /etc/systemd/system ] && { [ ! -e /etc/systemd/system/nexus-server-screen.path ] \
     || [ ! -e /etc/systemd/system/nexus-server-screen-keep.timer ]; }; then
  if sudo -n true 2>/dev/null && sudo -n bash scripts/server-screen.sh install >/dev/null 2>&1; then
    echo "🖥️  Server screen: on / off from Réglages › Serveur"
  else
    echo "⚠️  Server screen switch not installed yet. Once:  sudo bash scripts/server-screen.sh install"
  fi
fi

# ── Apply schema / pending migrations (as postgres superuser) ──
echo "🗄️  Running DB migrations..."
bash scripts/migrate-db.sh nexus

# ── Prune devDependencies after build ────────────────
echo "🧹 Pruning dev dependencies..."
npm prune --omit=dev
git checkout -- package-lock.json 2>/dev/null || true   # keep the tree clean for the next pull

# ── Restart PM2 ──────────────────────────────────────
echo "♻️  Restarting services..."
STEP=restarted
restart_nexus

# ── Verify the new backend is the one answering ─────
# (an old process started outside PM2 can keep port 3001: the new one then
#  crash-loops with EADDRINUSE while the old code keeps serving requests)
EXPECTED=$(git rev-parse --short=12 HEAD)
echo "🔎 Checking the running backend (expected build $EXPECTED)..."
if answers "$EXPECTED"; then
  STEP=done
  # (saved once it answers: a reboot starts the version that works)
  pm2 save || echo "⚠️  pm2 save failed: Nexus may not start by itself after a reboot"
  rm -rf "$KEPT"
  echo "✅ Deployment complete! Backend $RUNNING is running on port $PORT."
  pm2 status nexus-backend

  # ── Library folders Nexus cannot modify (delete / rename from the UI fails) ──
  env_val() { grep -E "^$1=" backend/.env 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '"' | tr -d "'"; }
  NOT_OWNED=""
  for key in MEDIA_ROOT FILMS_PATH SERIES_PATH ANIMES_PATH MANGA_PATH SCRIPTS_PATH; do
    dir=$(env_val "$key"); [ -d "$dir" ] || continue
    bad=$(find "$dir" -maxdepth 3 ! -user "$(id -un)" -print -quit 2>/dev/null || true)
    [ -n "$bad" ] && NOT_OWNED="$NOT_OWNED $dir"
  done
  if [ -n "$NOT_OWNED" ]; then
    MEDIA=$(env_val MEDIA_ROOT)
    echo ""
    if sudo -n true 2>/dev/null; then
      # Passwordless sudo: give the library back to the Nexus account now
      for dir in $NOT_OWNED; do sudo -n chown -R "$(id -un):" "$dir" || true; done
      echo "✅ Library folders given back to $(id -un):$NOT_OWNED"
    else
      echo "⚠️  Some library files do not belong to $(id -un): deleting or renaming them from Nexus will fail."
      echo "   Folders concerned:$NOT_OWNED"
      echo "   Fix (once):  sudo chown -R $(id -un): \"${MEDIA:-/media}\""
    fi
  fi
else
  echo ""
  echo "❌ The backend answering on port $PORT is NOT the new build."
  echo "   expected: $EXPECTED"
  echo "   running : ${RUNNING:-old version (no build info) or not answering}"
  echo ""
  echo "   Process listening on port $PORT:"
  { ss -ltnp 2>/dev/null | grep -E "[:.]$PORT[[:space:]]" \
    || lsof -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null \
    || sudo -n lsof -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null; } || echo "   (could not list it — try: sudo lsof -iTCP:$PORT -sTCP:LISTEN)"
  echo ""
  echo "   Last backend logs:"
  pm2 logs nexus-backend --lines 15 --nostream 2>/dev/null || true
  echo ""
  echo "   If another process holds the port (started by hand, systemd or another user):"
  echo "     sudo fuser -k $PORT/tcp && pm2 restart nexus-backend"
  exit 3
fi
