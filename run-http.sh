#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

set -a
if [ -f .env ]; then
  . ./.env
fi
set +a

# get_cf_clearance needs a display for headed CloakBrowser.
display_num=99
while [ -e "/tmp/.X${display_num}-lock" ]; do
  display_num=$((display_num + 1))
done
export DISPLAY=":${display_num}"

Xvfb "$DISPLAY" -screen 0 1920x1080x24 >/tmp/cloak-api-xvfb.log 2>&1 &
xvfb_pid=$!

(
  while kill -0 "$$" 2>/dev/null; do
    sleep 1
  done
  kill "$xvfb_pid" 2>/dev/null || true
) &

sleep 0.5
exec node dist/http-server.js
