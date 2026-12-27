#!/usr/bin/env bash
# Bundles the phone plugin and builds the .pbw. Pass platform names to build only those.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env.sh
npm run -s build:plugin
pebble build
