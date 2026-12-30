#!/usr/bin/env bash
# Packages of a CI job: bash .github/apt.sh <package…>
# A package mirror that stopped answering held a run until its time limit (December 2026, 30 min):
# short waits (apt asks another mirror next), a time limit on each try, three tries.
# The settings also serve the apt-get that « playwright install --with-deps » runs afterwards.
set -u
sudo tee /etc/apt/apt.conf.d/99-nexus >/dev/null <<'CONF'
Acquire::Retries "3";
Acquire::http::Timeout "15";
Acquire::https::Timeout "15";
DPkg::Lock::Timeout "60";
CONF
for try in 1 2 3; do
  sudo timeout -k 10 120 apt-get update -qq \
    && sudo timeout -k 10 240 apt-get install -y -qq "$@" >/dev/null \
    && exit 0
  echo "apt: try $try did not get the packages" >&2
  sudo dpkg --configure -a
done
exit 1
