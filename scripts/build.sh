#!/usr/bin/env bash
# Bundles the phone code and builds the .pbw in build/.
# --demo: the watch app gets canned replies and never contacts Paseo, for the emulator and store
#   screenshots only.
# --test: builds build/paseo-chat-test.pbw, a separate app named "Paseo test" that installs next to
#   the published one. It has its own settings on the phone.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env.sh

if [ "${1:-}" = --test ]; then
  app_id=8081dca7-3226-4f34-aeb2-bd1acfa70ff1
  test_id=b9d7b0b5-3c0e-4a52-9d5a-6f1f0c2e7a41
  copy="$(mktemp -d)"
  trap 'rm -rf "$copy"' EXIT
  cp -r package.json package-lock.json wscript bridge phone resources scripts src "$copy"
  ln -s "$PWD/node_modules" "$copy/node_modules"
  sed -i "s/$app_id/$test_id/; s/\"displayName\": \"Paseo chat\"/\"displayName\": \"Paseo test\"/" "$copy/package.json"
  sed -i "s/$app_id/$test_id/" "$copy/bridge/index.js"
  sed -i "s/Paseo chat/Paseo test/g" "$copy/src/config.html"
  "$copy/scripts/build.sh"
  mkdir -p build
  cp "$copy/build/$(basename "$copy").pbw" build/paseo-chat-test.pbw
  echo "Built build/paseo-chat-test.pbw"
  exit
fi

npm run -s build:plugin
if [ "${1:-}" = --demo ]; then npm run -s build:demo; else npm run -s build:bridge; fi
pebble build
