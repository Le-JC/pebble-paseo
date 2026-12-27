#!/usr/bin/env bash
# Bundles the phone code and builds the .pbw. With --demo, the watch app gets canned replies and
# never contacts Paseo: for the emulator and store screenshots only.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env.sh
npm run -s build:plugin
if [ "${1:-}" = --demo ]; then npm run -s build:demo; else npm run -s build:bridge; fi
pebble build
