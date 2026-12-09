#!/bin/zsh
# Double-click this file to stop Voyage Loom. Your recordings are not touched.
PIDS=$(lsof -ti tcp:4747 -sTCP:LISTEN 2>/dev/null)
if [ -n "$PIDS" ]; then
	echo "$PIDS" | xargs kill
	echo "Voyage Loom stopped."
else
	echo "Voyage Loom was not running."
fi
