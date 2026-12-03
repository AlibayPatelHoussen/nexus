#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════════════
#  Nexus — Node.js on the server, moved to a supported version (LTS)
#
#  sudo bash scripts/node-upgrade.sh        Node.js 26 (LTS, security fixes until April 2029)
#  sudo bash scripts/node-upgrade.sh 24     another major version (22, 24, 26…), also to go back
#
#  1. NodeSource's packages of that version (the way setup-server.sh installs Node.js);
#  2. pm2 moved onto it (pm2 update: the processes it runs are kept);
#  3. Nexus rebuilt for it and restarted (scripts/deploy.sh: its packages — node-pty compiled
#     again —, the build, the health check).
#  Every other Node.js program of the server uses that version too.
# ══════════════════════════════════════════════════════════════════════
set -euo pipefail

MAJOR=${1:-26}
[[ $MAJOR =~ ^[0-9]{2}$ ]] || { echo "❌ La version est un nombre : 22, 24, 26…"; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "❌ Lance-le avec sudo : sudo bash scripts/node-upgrade.sh${1:+ $1}"; exit 1; }

NEXUS_DIR=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
OWNER=$(stat -c %U "$NEXUS_DIR")
[ "$OWNER" != root ] || { echo "❌ $NEXUS_DIR appartient à root : Nexus tourne normalement sous ton compte"; exit 1; }
as_owner() { sudo -u "$OWNER" -H "$@"; }

before=$(node -v 2>/dev/null || echo "aucune")
old=${before#v}; old=${old%%.*}
if [[ $before == "v$MAJOR."* ]]; then
  echo "✅ Node.js est déjà en version $MAJOR ($before) : rien à faire."
  exit 0
fi
echo "🟢 Node.js : $before → $MAJOR"
echo ""

# ── 1. Node.js (NodeSource) ─────────────────────────────────────────
echo "📦 Installation de Node.js $MAJOR…"
setup=$(mktemp)
trap 'rm -f "$setup"' EXIT
if ! curl -fsSL "https://deb.nodesource.com/setup_$MAJOR.x" -o "$setup"; then
  echo "❌ NodeSource ne propose pas Node.js $MAJOR (ou pas d'Internet) : rien n'a changé."
  exit 1
fi
bash "$setup" >/dev/null
# (--allow-downgrades: going back to an older version)
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --allow-downgrades nodejs >/dev/null
after=$(node -v)
if [[ $after != "v$MAJOR."* ]]; then
  echo "❌ Node.js est toujours en $after : l'installation n'a pas pris la version $MAJOR."
  exit 1
fi
echo "✅ Node.js $after"
# The global tools (pm2…) are kept; the ones with a compiled part are rebuilt for this version
npm rebuild -g >/dev/null 2>&1 || true

# ── 2. pm2 on the new version ───────────────────────────────────────
if as_owner bash -c 'command -v pm2' >/dev/null; then
  echo "🔁 pm2 passe sur Node.js $MAJOR…"
  as_owner pm2 update >/dev/null 2>&1 || echo "⚠️  pm2 update a échoué : redémarre le serveur après la fin (sudo reboot)."
fi

# ── 3. Nexus rebuilt and restarted ──────────────────────────────────
echo "🔨 Nexus reconstruit pour Node.js $MAJOR (quelques minutes)…"
echo ""
if ! as_owner bash "$NEXUS_DIR/scripts/deploy.sh"; then
  echo ""
  echo "❌ Nexus n'a pas pu être reconstruit sur Node.js $MAJOR (voir ci-dessus)."
  if [[ $old =~ ^[0-9]+$ ]]; then echo "   Pour revenir à Node.js $old : sudo bash scripts/node-upgrade.sh $old"; fi
  exit 1
fi
echo ""
echo "✅ Nexus tourne sur Node.js $after (avant : $before)."
