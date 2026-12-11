#!/usr/bin/env bash
# Print docs/pitch/pitch.html to docs/pitch/cauce-pitch.pdf with headless Chrome.
# Needs Chrome or Chromium; set CHROME to its binary if it isn't found.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
chrome="${CHROME:-}"
if [ -z "$chrome" ]; then
  for c in \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "/Applications/Chromium.app/Contents/MacOS/Chromium" \
    google-chrome google-chrome-stable chromium chromium-browser; do
    if command -v "$c" >/dev/null 2>&1 || [ -x "$c" ]; then chrome="$c"; break; fi
  done
fi
if [ -z "$chrome" ]; then
  echo "Chrome or Chromium not found. Set CHROME=/path/to/chrome." >&2
  exit 1
fi
"$chrome" --headless=new --disable-gpu --no-pdf-header-footer \
  --virtual-time-budget=5000 \
  --print-to-pdf="$here/cauce-pitch.pdf" "file://$here/pitch.html" 2>/dev/null
echo "Wrote $here/cauce-pitch.pdf"
