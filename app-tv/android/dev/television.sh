#!/bin/bash
# An Android TV without a television: the emulator of the Android SDK.
#   bash television.sh start   waits until it is ready; then adb, or: node television.mjs
#   bash television.sh stop
# Android 14; Android 9 without /dev/kvm, all by the processor: very slow, and Android 14 does not start then
# (its parts have one second each to be there).
set -euo pipefail
SDK="${ANDROID_HOME:?where the Android SDK is}"
ADB="$SDK/platform-tools/adb"
TOOLS="$(ls -d "$SDK"/cmdline-tools/latest/bin "$SDK"/cmdline-tools/*/bin 2>/dev/null | head -1)"
LOG="${TMPDIR:-/tmp}/emulator.log"

if [ "${1:-start}" = stop ]; then "$ADB" emu kill || true; exit 0; fi
if [ -w /dev/kvm ]; then android=34 minutes=6 how=(-accel on)
else android=28 minutes=20 how=(-accel off); export ANDROID_I_WANT_MY_TCG=yes; fi
IMAGE="${TV_IMAGE:-system-images;android-$android;android-tv;x86}"
# (said to both: with XDG_CONFIG_HOME, as on GitHub, avdmanager puts the television where the emulator does not look)
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"; mkdir -p "$ANDROID_AVD_HOME"
# (yes is stopped by its reader: not an error)
(yes || true) 2>/dev/null | "$TOOLS/sdkmanager" --install "$IMAGE" emulator platform-tools >/dev/null
echo no | "$TOOLS/avdmanager" create avd --force -n nexus-tv -k "$IMAGE" -d tv_1080p >/dev/null
# adb first: it makes the key that the television is given as it starts, without which the recent ones answer nobody
"$ADB" start-server
nohup "$SDK/emulator/emulator" -avd nexus-tv "${how[@]}" -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -camera-back none -memory 3072 > "$LOG" 2>&1 &
tv=$! SECONDS=0
ready() { [ "$(timeout 20 "$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; }
until ready; do
  if [ $SECONDS -gt $((minutes * 60)) ] || ! kill -0 "$tv" 2>/dev/null; then
    echo "❌ the television does not start:"
    "$ADB" devices || true
    ls -l /dev/kvm || true
    tail -80 "$LOG"
    exit 1
  fi
  sleep 2
done
"$ADB" shell settings put global window_animation_scale 0
"$ADB" shell getprop ro.build.fingerprint
