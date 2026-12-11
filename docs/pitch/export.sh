#!/usr/bin/env bash
# Print docs/pitch/pitch.html to docs/pitch/cauce-pitch.pdf with headless Chrome.
# Needs Chrome or Chromium; set CHROME to its binary if it isn't found, and
# CHROME_FLAGS for extra flags (e.g. --no-sandbox in a Linux container).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/cauce-pitch.pdf"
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
# file:// URL with spaces and # percent-encoded.
url="file://$(printf '%s' "$here/pitch.html" | sed -e 's/%/%25/g' -e 's/ /%20/g' -e 's/#/%23/g')"
rm -f "$out"
# shellcheck disable=SC2086
"$chrome" --headless=new --disable-gpu --no-pdf-header-footer \
  --virtual-time-budget=5000 ${CHROME_FLAGS:-} \
  --print-to-pdf="$out" "$url"
if [ ! -s "$out" ]; then
  echo "Chrome did not write $out" >&2
  exit 1
fi
echo "Wrote $out"
