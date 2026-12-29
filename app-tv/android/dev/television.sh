#!/bin/bash
# An Android TV without a television: the emulator of the Android SDK (without /dev/kvm: very slow, see the README).
#   bash television.sh start   waits until it is ready; then adb, or: node television.mjs
#   bash television.sh stop
set -euo pipefail
SDK="${ANDROID_HOME:?where the Android SDK is}"
IMAGE="${TV_IMAGE:-system-images;android-34;android-tv;x86}"
ADB="$SDK/platform-tools/adb"
TOOLS="$(ls -d "$SDK"/cmdline-tools/latest/bin "$SDK"/cmdline-tools/*/bin 2>/dev/null | head -1)"

if [ "${1:-start}" = stop ]; then "$ADB" emu kill || true; exit 0; fi
# (yes is stopped by its reader: not an error)
(yes || true) | "$TOOLS/sdkmanager" --install "$IMAGE" emulator platform-tools >/dev/null
echo no | "$TOOLS/avdmanager" create avd --force -n nexus-tv -k "$IMAGE" -d tv_1080p >/dev/null
SLOWLY=(); [ -w /dev/kvm ] || { export ANDROID_I_WANT_MY_TCG=yes; SLOWLY=(-accel off); }
LOG="${TMPDIR:-/tmp}/emulator.log"
nohup "$SDK/emulator/emulator" "${SLOWLY[@]}" -avd nexus-tv -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -camera-back none -memory 3072 > "$LOG" 2>&1 &
tv=$!
ready() { [ "$(timeout 20 "$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; }
# (20 minutes at most: without /dev/kvm it takes a few)
for _ in $(seq 1 400); do ready && break; kill -0 "$tv" 2>/dev/null || break; sleep 3; done
ready || { echo "❌ the television does not start:"; tail -40 "$LOG"; exit 1; }
"$ADB" shell settings put global window_animation_scale 0
"$ADB" shell getprop ro.build.fingerprint
