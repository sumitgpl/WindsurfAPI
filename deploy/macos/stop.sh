#!/usr/bin/env bash
# WindsurfAPI — stop the background process
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PID_FILE="$SCRIPT_DIR/windsurfapi.pid"

if [ ! -f "$PID_FILE" ]; then
  echo "PID file not found. WindsurfAPI may not be running."
  exit 0
fi

PID=$(cat "$PID_FILE")
if kill -0 "$PID" 2>/dev/null; then
  kill "$PID"
  rm -f "$PID_FILE"
  echo "WindsurfAPI (PID $PID) stopped."
else
  echo "Process $PID no longer exists. Removing the PID file."
  rm -f "$PID_FILE"
fi
