#!/bin/zsh
# Double-click this file to start Voyage Loom and open it in Chrome.
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
PORT=4747
URL="http://localhost:$PORT"

if curl -fs "$URL/api/health" >/dev/null 2>&1; then
	echo "Voyage Loom is already running."
else
	if ! command -v node >/dev/null 2>&1; then
		echo "Node.js was not found, so Voyage Loom cannot start."
		echo "Press Return to close."
		read
		exit 1
	fi
	[ -d node_modules ] || npm install --no-fund --no-audit
	# Build the whole-screen capture helper once (needs Xcode's Swift compiler).
	if [ ! -x bin/vl-capture ] && command -v swiftc >/dev/null 2>&1; then
		mkdir -p bin
		swiftc -O -swift-version 5 -o bin/vl-capture native/vl-capture.swift 2>/dev/null || echo "Could not build the screen capture helper; Chrome's own screen picker will be used."
	fi
	nohup node server.mjs > .voyage-loom.log 2>&1 &
	disown
	for i in {1..60}; do
		curl -fs "$URL/api/health" >/dev/null 2>&1 && break
		sleep 0.1
	done
	if ! curl -fs "$URL/api/health" >/dev/null 2>&1; then
		echo "Voyage Loom did not start. Details:"
		tail -20 .voyage-loom.log
		echo "Press Return to close."
		read
		exit 1
	fi
	echo "Voyage Loom started."
fi

open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"
echo "Voyage Loom is open at $URL. You can close this window; it keeps running."
