#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════════════
#  Nexus — Node.js on the server, moved to a supported version (LTS)
#
#  sudo bash scripts/node-upgrade.sh        Node.js 26 (LTS, security fixes until April 2029)
#  sudo bash scripts/node-upgrade.sh 24     another major version (22, 24, 26…), also to go back
#
#  1. NodeSource's packages of that version (the way setup-server.sh installs Node.js);
#  2. pm2 moved onto it (pm2 update: the processes it runs are kept);
#  3. Nexus rebuilt for it and restarted (scripts/deploy.sh: its packages, the build, the health
#     check), one deployment at a time with the automatic ones.
#  It runs as a systemd service of its own (nexus-node-upgrade), outside Nexus: Nexus restarts
#  during step 2, and its Terminal with it — the upgrade goes on. This terminal only follows it;
#  started again later, it does the steps not done yet. Every other Node.js program of the
#  server uses that version too.
# ══════════════════════════════════════════════════════════════════════
set -euo pipefail

MAJOR=${1:-26}
[[ $MAJOR =~ ^[0-9]{2}$ ]] || { echo "❌ La version est un nombre : 22, 24, 26…"; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "❌ Lance-le avec sudo : sudo bash scripts/node-upgrade.sh${1:+ $1}"; exit 1; }

SELF=$(readlink -f "$0")
NEXUS_DIR=$(cd "$(dirname "$SELF")/.." && pwd)
UNIT=nexus-node-upgrade
RESULT=/run/$UNIT.result

# ── Started by hand: the work goes to a service of its own, this terminal follows it ──
if [ -z "${NEXUS_NODE_UPGRADE_RUN:-}" ]; then
  if systemctl is-active --quiet "$UNIT" 2>/dev/null; then
    echo "⏳ Une mise à jour de Node.js est déjà en cours. Son journal :"
  else
    rm -f "$RESULT"
    systemctl reset-failed "$UNIT" >/dev/null 2>&1 || true
    systemd-run --quiet --unit="$UNIT" --collect --setenv=NEXUS_NODE_UPGRADE_RUN=1 bash "$SELF" "$MAJOR"
    echo "▶ Mise à jour lancée sur le serveur lui-même : elle continue même si ce terminal se coupe"
    echo "  (Nexus redémarre pendant l'opération). Pour la suivre à nouveau :"
    echo "    sudo journalctl -u $UNIT -f -o cat"
  fi
  echo ""
  journalctl -u "$UNIT" -f -o cat -n 100 & follow=$!
  sleep 2
  while systemctl is-active --quiet "$UNIT" 2>/dev/null; do sleep 2; done
  sleep 1; kill "$follow" 2>/dev/null || true; wait "$follow" 2>/dev/null || true
  rc=$(cat "$RESULT" 2>/dev/null || echo 1)
  exit "$rc"
fi

# ── The upgrade itself (in the service) ─────────────────────────────
trap 'echo $? > "$RESULT"' EXIT
OWNER=$(stat -c %U "$NEXUS_DIR")
[ "$OWNER" != root ] || { echo "❌ $NEXUS_DIR appartient à root : Nexus tourne normalement sous ton compte"; exit 1; }
as_owner() { sudo -u "$OWNER" -H "$@"; }

before=$(node -v 2>/dev/null || echo "aucune")
old=${before#v}; old=${old%%.*}

# 1. Node.js (NodeSource)
if [[ $before == "v$MAJOR."* ]]; then
  echo "✅ Node.js est déjà en version $MAJOR ($before)"
else
  echo "📦 Installation de Node.js $MAJOR (avant : $before)…"
  setup=$(mktemp)
  if ! curl -fsSL "https://deb.nodesource.com/setup_$MAJOR.x" -o "$setup"; then
    rm -f "$setup"
    echo "❌ NodeSource ne propose pas Node.js $MAJOR (ou pas d'Internet) : rien n'a changé."
    exit 1
  fi
  bash "$setup" >/dev/null 2>&1
  rm -f "$setup"
  # (--allow-downgrades: going back to an older version)
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --allow-downgrades nodejs >/dev/null
  if [[ $(node -v) != "v$MAJOR."* ]]; then
    echo "❌ Node.js est toujours en $(node -v) : l'installation n'a pas pris la version $MAJOR."
    exit 1
  fi
  echo "✅ Node.js $(node -v)"
  # The global tools (pm2…) are kept; the ones with a compiled part are rebuilt for this version
  npm rebuild -g >/dev/null 2>&1 || true
fi

# 2. pm2 on the new version (Nexus restarts: a Terminal open in Nexus closes, this goes on)
if as_owner bash -c 'command -v pm2' >/dev/null; then
  echo "🔁 pm2 passe sur Node.js $MAJOR (Nexus redémarre)…"
  as_owner pm2 update >/dev/null 2>&1 || echo "⚠️  pm2 update a échoué : redémarre le serveur à la fin (sudo reboot)."
fi

# 3. Nexus rebuilt and restarted, never during an automatic deployment
echo "🔨 Nexus reconstruit pour Node.js $MAJOR (quelques minutes)…"
mkdir -p "$NEXUS_DIR/logs" && chown "$OWNER": "$NEXUS_DIR/logs"
if ! as_owner flock "$NEXUS_DIR/logs/.auto-deploy.lock" bash "$NEXUS_DIR/scripts/deploy.sh"; then
  echo ""
  echo "❌ Nexus n'a pas pu être reconstruit sur Node.js $MAJOR (voir ci-dessus)."
  if [[ $old =~ ^[0-9]+$ ]] && [ "$old" != "$MAJOR" ]; then
    echo "   Pour revenir à Node.js $old : sudo bash scripts/node-upgrade.sh $old"
  fi
  exit 1
fi
echo ""
echo "✅ Nexus tourne sur Node.js $(node -v)."
