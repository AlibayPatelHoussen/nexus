#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════════════
#  Nexus — the server's screen (the monitor plugged into it), on / off
#  from Réglages › Serveur (admins).
#
#  Nexus does not run as root: it only writes logs/.screen-request
#  (« on » / « off »); the systemd unit nexus-server-screen.path sees it
#  and runs this script as root (« apply »), which wakes or blanks tty1
#  with setterm and writes logs/.screen-state for Nexus to read.
#  At boot the last choice is applied again, and every minute while it is « off »
#  (the console lights up again by itself: a kernel message — the Wi-Fi
#  dongle replugged —, the login prompt shown again when the address
#  changes, a key pressed): an « off » screen stays off.
#
#  sudo bash scripts/server-screen.sh install     install + start
#  sudo bash scripts/server-screen.sh on | off    now, by hand
#  bash scripts/server-screen.sh status           what Nexus was told last
#  sudo bash scripts/server-screen.sh uninstall   remove
# ══════════════════════════════════════════════════════════════════════
set -u

NAME=nexus-server-screen
DIR=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
LOGS=${SERVER_SCREEN_DIR:-$DIR/logs}
REQ=$LOGS/.screen-request
STATE=$LOGS/.screen-state
TTY=${SERVER_SCREEN_TTY:-/dev/tty1}

need_root() { [ "$(id -u)" = 0 ] || { echo "À lancer avec sudo : sudo bash $0 ${1:-}"; exit 1; }; }

# The owner's commands (root): blank and power the screen down, or wake it
screen() {
  case $1 in
    off) TERM=linux setterm --powersave powerdown --blank force <"$TTY" >"$TTY" ;;
    on)  TERM=linux setterm --blank poke <"$TTY" >"$TTY" ;;
  esac
}

# logs/ belongs to Nexus' account: written through a new file renamed over the old one,
# never by following a link that account could have left there
write_state() {
  local tmp
  tmp=$(mktemp "$LOGS/.screen-state.XXXXXX") || return 1
  printf '%s %s\n' "$1" "$(date -u +%FT%TZ)" >"$tmp"
  chown --reference="$LOGS" "$tmp" 2>/dev/null || true
  chmod 644 "$tmp"
  mv -fT "$tmp" "$STATE"
}

# What Nexus asked: the first word of the request file, « on » or « off » only (anything else: nothing done)
wanted() {
  [ -f "$REQ" ] && [ ! -L "$REQ" ] || return 1
  local w
  w=$(head -c 16 -- "$REQ" | tr -cd 'a-z ' | awk '{print $1}')
  case $w in on|off) echo "$w" ;; *) return 1 ;; esac
}

do_apply() {
  need_root apply
  local w
  w=$(wanted) || exit 0
  if screen "$w" 2>/dev/null; then write_state "$w"; else write_state error; exit 1; fi
}

# Every minute (timer): blanks it again while « off » is the choice; never wakes it (« on » leaves the
# console's own blanking alone), writes nothing unless setterm fails
do_keep() {
  need_root keep
  [ "$(wanted)" = off ] || exit 0
  screen off 2>/dev/null || { write_state error; exit 1; }
}

do_set() {
  need_root "$1"
  screen "$1" || { echo "❌ setterm a échoué sur $TTY"; exit 1; }
  # Nexus shows the same as the screen
  if [ -d "$LOGS" ]; then
    local tmp
    tmp=$(mktemp "$LOGS/.screen-request.XXXXXX") && printf '%s\n' "$1" >"$tmp" && chown --reference="$LOGS" "$tmp" 2>/dev/null
    [ -n "${tmp:-}" ] && chmod 644 "$tmp" && mv -fT "$tmp" "$REQ"
    write_state "$1"
  fi
  echo "✅ Écran du serveur : $1"
}

do_install() {
  need_root install
  command -v setterm >/dev/null || { echo "❌ setterm introuvable (paquet util-linux)"; exit 1; }
  local user
  user=$(stat -c %U "$DIR")
  sudo -u "$user" mkdir -p "$LOGS"
  [ -e "$REQ" ] || sudo -u "$user" touch "$REQ"
  cat > /etc/systemd/system/$NAME.service <<EOF
[Unit]
Description=Nexus — the server's screen on / off (asked from Réglages)
After=getty@tty1.service

[Service]
Type=oneshot
ExecStart=/bin/bash $DIR/scripts/server-screen.sh apply
TimeoutStartSec=30s

[Install]
WantedBy=multi-user.target
EOF
  cat > /etc/systemd/system/$NAME-keep.service <<EOF
[Unit]
Description=Nexus — the server's screen kept off while « off » is the choice

[Service]
Type=oneshot
ExecStart=/bin/bash $DIR/scripts/server-screen.sh keep
TimeoutStartSec=30s
EOF
  cat > /etc/systemd/system/$NAME-keep.timer <<EOF
[Unit]
Description=Nexus — the server's screen kept off (every minute)

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
AccuracySec=5s

[Install]
WantedBy=timers.target
EOF
  cat > /etc/systemd/system/$NAME.path <<EOF
[Unit]
Description=Nexus — the server's screen, asked from Réglages

[Path]
PathChanged=$REQ
Unit=$NAME.service

[Install]
WantedBy=paths.target
EOF
  systemctl daemon-reload
  systemctl enable --now $NAME.path $NAME-keep.timer >/dev/null
  # At boot: the last choice again
  systemctl enable $NAME.service >/dev/null
  echo "✅ Écran du serveur : réglable dans Nexus (Réglages › Serveur)"
}

do_uninstall() {
  need_root uninstall
  systemctl disable --now $NAME.path $NAME.service $NAME-keep.timer 2>/dev/null
  rm -f /etc/systemd/system/$NAME.service /etc/systemd/system/$NAME.path \
        /etc/systemd/system/$NAME-keep.service /etc/systemd/system/$NAME-keep.timer
  systemctl daemon-reload
  echo "✅ Retiré"
}

case "${1:-}" in
  install)   do_install ;;
  uninstall) do_uninstall ;;
  apply)     do_apply ;;
  keep)      do_keep ;;
  on|off)    do_set "$1" ;;
  status)    cat "$STATE" 2>/dev/null || echo "on (jamais changé)" ;;
  *)         echo "Usage : sudo bash $0 install | on | off | status | uninstall"; exit 1 ;;
esac
