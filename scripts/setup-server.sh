#!/bin/bash
# ═══════════════════════════════════════════════════════
# Nexus — Server Setup Script (Ubuntu 24.04)
# Run once on a fresh server (a second run finishes what the first one did not):
#   bash scripts/setup-server.sh
# ═══════════════════════════════════════════════════════

set -e

echo "🔧 Setting up Nexus server..."

# ── Node.js 26 (LTS until April 2029; scripts/node-upgrade.sh moves a server to another) ──
if ! command -v node &> /dev/null; then
  echo "📦 Installing Node.js 26..."
  curl -fsSL https://deb.nodesource.com/setup_26.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "Node $(node -v) / npm $(npm -v)"

# ── PM2 ──────────────────────────────────────────────
if ! command -v pm2 &> /dev/null; then
  echo "📦 Installing PM2..."
  sudo npm install -g pm2
  pm2 startup systemd -u $USER --hp $HOME | tail -1 | sudo bash
fi

# ── PostgreSQL ───────────────────────────────────────
if ! command -v psql &> /dev/null; then
  echo "📦 Installing PostgreSQL..."
  sudo apt-get install -y postgresql postgresql-contrib
  sudo systemctl enable postgresql
  sudo systemctl start postgresql
fi

# ── Python3 ──────────────────────────────────────────
sudo apt-get install -y python3 python3-pip

# ── Build tools (for node-pty) ────────────────────────
sudo apt-get install -y build-essential python3-dev

# ── ffmpeg (on-the-fly conversion of MKV/AVI/HEVC… for the browser player) ──
if ! command -v ffmpeg &> /dev/null || ! command -v ffprobe &> /dev/null; then
  echo "📦 Installing ffmpeg..."
  sudo apt-get install -y ffmpeg
fi
echo "ffmpeg: $(ffmpeg -version | head -1)"

# ── poppler-utils (PDF manga pages converted to images on the server) ──
if ! command -v pdftoppm &> /dev/null; then
  sudo apt-get install -y poppler-utils
fi

# ── aria2 (torrents of downloaders/oxtorrent.py and torrent911.py) ──
if ! command -v aria2c &> /dev/null; then
  sudo apt-get install -y aria2
fi

# ── guessit (OxTorrent / Torrent911 release names) ──
python3 -c "import guessit" &> /dev/null || sudo apt-get install -y python3-guessit || true

# ── numpy (fusion.py: the VF and the VOSTFR of a film or an episode in one file) ──
python3 -c "import numpy" &> /dev/null || sudo apt-get install -y python3-numpy || true

# ── Xvfb (the screen in memory of scanmanga.py's Chrome; its Python packages: deploy.sh) ──
command -v Xvfb &> /dev/null || sudo apt-get install -y xvfb || true

# ── Setup PostgreSQL DB ──────────────────────────────
echo "🗄️  Setting up database..."
DB_NAME="nexus"
DB_USER="nexus_houssen"
psql_su() { sudo -u postgres psql -v ON_ERROR_STOP=1 -q "$@"; }
[ "$(psql_su -tAc "SELECT 1 FROM pg_roles WHERE rolname = '$DB_USER'")" = 1 ] || psql_su -c "CREATE USER $DB_USER"
[ "$(psql_su -tAc "SELECT 1 FROM pg_database WHERE datname = '$DB_NAME'")" = 1 ] || psql_su -c "CREATE DATABASE $DB_NAME OWNER $DB_USER"

# ── Clone repo ───────────────────────────────────────
NEXUS_DIR="/opt/nexus"
if [ ! -d "$NEXUS_DIR" ]; then
  echo "📁 Cloning Nexus..."
  sudo git clone https://github.com/AlibayPatelHoussen/nexus.git "$NEXUS_DIR"
  sudo chown -R $USER:$USER "$NEXUS_DIR"
fi

# ── Create .env (its secrets are made here, never shown; only this account can read it) ──
ENV_FILE="$NEXUS_DIR/backend/.env"
if [ ! -f "$ENV_FILE" ]; then
  DB_PASS=$(openssl rand -hex 32)
  psql_su <<< "ALTER USER $DB_USER WITH PASSWORD '$DB_PASS';"
  touch "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  cat > "$ENV_FILE" << EOF
NODE_ENV=production
PORT=3001
FRONTEND_URL=https://nexus.houssen-serveur.com

DB_HOST=localhost
DB_PORT=5432
DB_NAME=$DB_NAME
DB_USER=$DB_USER
DB_PASSWORD=$DB_PASS

JWT_SECRET=$(openssl rand -hex 64)
JWT_REFRESH_SECRET=$(openssl rand -hex 64)
JWT_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=30d

MEDIA_ROOT=/media
FILMS_PATH=/media/films
SERIES_PATH=/media/series
ANIMES_PATH=/media/animes
MANGA_PATH=/media/scans
YOUTUBE_PATH=/media/youtube
SCRIPTS_PATH=/media/scripts

TMDB_API_KEY=YOUR_TMDB_KEY_HERE

LOG_LEVEL=info
LOG_FILE=/opt/nexus/logs/nexus.log
EOF
  echo "✅ Created .env — edit TMDB_API_KEY manually"
fi

# ── Run schema (as postgres superuser to avoid permission issues) ─────
echo "🗄️  Running database schema..."
cd "$NEXUS_DIR"
bash scripts/migrate-db.sh "$DB_NAME"

# Grant table-level privileges to nexus_houssen
sudo -u postgres psql -d "$DB_NAME" -c "GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO $DB_USER;" 2>/dev/null || true
sudo -u postgres psql -d "$DB_NAME" -c "GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO $DB_USER;" 2>/dev/null || true
sudo -u postgres psql -d "$DB_NAME" -c "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO $DB_USER;" 2>/dev/null || true
sudo -u postgres psql -d "$DB_NAME" -c "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO $DB_USER;" 2>/dev/null || true

# ── Install & build ──────────────────────────────────
echo "📦 Installing & building Nexus..."
npm ci
npm run build

mkdir -p logs

# ── First admin account (once Nexus is installed: its library hashes the password) ──
ADMIN_USER="houssen"
ADMIN_PASS=""
if [ "$(psql_su -d "$DB_NAME" -tAc "SELECT 1 FROM users WHERE role = 'admin' LIMIT 1")" != 1 ]; then
  echo "👤 Creating admin user..."
  # (Nexus asks for an upper case and a lower case letter and a digit)
  ADMIN_PASS="Nx$(openssl rand -hex 10)7"
  ADMIN_HASH=$(ADMIN_PASS="$ADMIN_PASS" node -e "console.log(require('bcryptjs').hashSync(process.env.ADMIN_PASS, 12))")
  psql_su -d "$DB_NAME" <<< "INSERT INTO users (username, email, password, role) VALUES ('$ADMIN_USER', 'admin@nexus.local', '$ADMIN_HASH', 'admin');"
fi

# ── Start PM2 ────────────────────────────────────────
pm2 start ecosystem.config.cjs --env production
pm2 save

echo ""
echo "✅ Setup complete!"
echo ""
echo "📋 Next steps:"
echo "   1. Edit /opt/nexus/backend/.env — add your TMDB_API_KEY"
echo "   2. Add Cloudflare Tunnel: nexus.houssen-serveur.com → localhost:3001"
echo "   3. Login at https://nexus.houssen-serveur.com"
echo "   4. Change your password in Settings"
echo ""
pm2 status
if [ -n "$ADMIN_PASS" ]; then
  echo ""
  echo "🔑 Admin account — shown only now, note it:"
  echo "   Username: $ADMIN_USER"
  echo "   Password: $ADMIN_PASS"
fi
