#!/usr/bin/env bash
# Wraps src/app.html (written as an Artifact page body: <title>, <style>, markup,
# <script>) in a complete document and writes out/index.html. No dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=src/app.html
OUT=out
rm -rf "$OUT"; mkdir -p "$OUT"
{
  printf '%s\n' '<!doctype html>' '<html lang="en">' '<head>' \
    '<meta charset="utf-8">' \
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' \
    '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22%3E%3Crect width=%2216%22 height=%2216%22 rx=%224%22 fill=%22%23141820%22/%3E%3Cpath d=%22M4 3v10M12 3v10%22 stroke=%22%23fff%22 stroke-width=%221.4%22 stroke-dasharray=%222 2%22/%3E%3Cpath d=%22M4.5 6h6.5M9.5 4.5l1.5 1.5-1.5 1.5%22 stroke=%22%23fff%22 stroke-width=%221.4%22 fill=%22none%22/%3E%3C/svg%3E">' \
    '<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}img{max-width:100%}[hidden]{display:none!important}</style>' \
    '</head>' '<body>'
  cat "$SRC"
  printf '%s\n' '</body>' '</html>'
} > "$OUT/index.html"

# Verify in a way that cannot silently pass: the page, its title and its script must all be there.
grep -q '<title>Sequence Demo</title>' "$OUT/index.html" || { echo "build: title missing" >&2; exit 1; }
grep -q 'function renderCanvas()' "$OUT/index.html" || { echo "build: app script missing" >&2; exit 1; }
SIZE=$(wc -c < "$OUT/index.html")
[ "$SIZE" -gt 100000 ] || { echo "build: out/index.html is only $SIZE bytes" >&2; exit 1; }
# Passkey support for the sign-in dialog, loaded only when someone uses a passkey.
mkdir -p "$OUT/vendor"
cp node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js "$OUT/vendor/simplewebauthn-browser.umd.min.js"
# The ElevenLabs browser SDK and its resampler, loaded only when a voice step runs on the customer screen (both MIT).
cp node_modules/@elevenlabs/client/dist/lib.iife.js "$OUT/vendor/elevenlabs-client.iife.js"
cp node_modules/@alexanderolsen/libsamplerate-js/dist/libsamplerate.worklet.js "$OUT/vendor/libsamplerate.worklet.js"
# The skill that maps a codebase into a diagram, for people's own agents to fetch.
mkdir -p "$OUT/skill"
cp skill/SKILL.md skill/format.md skill/validate.mjs "$OUT/skill/"
# The endpoint catalogs the editor's API picker loads on demand.
mkdir -p "$OUT/catalog"
cp catalog/*.json "$OUT/catalog/"
for f in index stripe; do [ -s "$OUT/catalog/$f.json" ] || { echo "build: catalog/$f.json missing" >&2; exit 1; }; done
N=$(ls "$OUT/catalog"/*.json | wc -l)
echo "built $OUT/index.html ($SIZE bytes) and $N catalog file(s)"
