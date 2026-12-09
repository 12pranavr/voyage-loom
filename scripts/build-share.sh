#!/bin/zsh
# Copies the editor into the share site, so a link shared "for an editor" opens the
# very same editor in the browser. Run before deploying share/ (npm run share:deploy does both).
set -e
cd "$(dirname "$0")/.."
mkdir -p share/public/lib
cp public/app.js public/editor.js public/app.css public/icon.svg share/public/
cp lib/layout.mjs share/public/lib/
echo "Copied the editor into share/public"
