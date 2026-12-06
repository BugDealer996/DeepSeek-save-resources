#!/usr/bin/env bash
# One-shot blackbox browser test runner for ai-save-resources.
# Requires Google Chrome on macOS. Uses CDP on port 9333 and harness on 8792.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PORT=9333
PROFILE="$HERE/.chrome-profile"
LOG="$HERE/.chrome.log"

cleanup() {
  if [ -n "${CHROME_PID:-}" ]; then kill "$CHROME_PID" 2>/dev/null || true; fi
  if [ -n "${SERVER_PID:-}" ]; then kill "$SERVER_PID" 2>/dev/null || true; fi
}
trap cleanup EXIT

echo "==> starting harness server"
node "$HERE/server.js" >"$HERE/.server.log" 2>&1 &
SERVER_PID=$!
sleep 1

echo "==> starting Chrome (CDP :$PORT)"
rm -rf "$PROFILE"
"$CHROME" --headless=new --no-sandbox --disable-gpu \
  --remote-debugging-port=$PORT --user-data-dir="$PROFILE" \
  --no-first-run --no-default-browser-check \
  "http://localhost:8792/harness.html" >"$LOG" 2>&1 &
CHROME_PID=$!
sleep 3

echo "==> running scenario suites (REAL modules + real dialog buttons)"
E2E_PORT=$PORT node "$HERE/text-scenarios.js"
echo
E2E_PORT=$PORT node "$HERE/file-scenarios.js"
echo
E2E_PORT=$PORT node "$HERE/edge-scenarios.js"
echo
E2E_PORT=$PORT node "$HERE/chip-styles-scenarios.js"

echo "==> done"
