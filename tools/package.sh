#!/usr/bin/env bash
# Builds the Chrome Web Store upload zip with ONLY the files the extension needs
# (no .git, docs, tools or personal files).  Usage: ./tools/package.sh
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
OUT="dist/vk-pdf-downloader-${VERSION}.zip"
FILES=(manifest.json background.js vkparse.js report.js sidepanel.html sidepanel.js sidepanel.css icons/icon16.png icons/icon32.png icons/icon48.png icons/icon128.png)
for f in "${FILES[@]}"; do [ -f "$f" ] || { echo "missing: $f" >&2; exit 1; }; done
mkdir -p dist
rm -f "$OUT"
zip -X -q "$OUT" "${FILES[@]}"
echo "Built $OUT"
unzip -l "$OUT"
