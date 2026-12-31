#!/usr/bin/env bash
# WindsurfAPI — start in the background on macOS (nohup, keeps running after the terminal closes)
# The log goes to windsurfapi.log next to the executable.
# Stop with: ./stop.sh or kill $(cat windsurfapi.pid)
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

ARCH="$(uname -m)"
if [ "$ARCH" = "arm64" ]; then
  EXE="$SCRIPT_DIR/windsurfapi-macos-arm64"
else
  EXE="$SCRIPT_DIR/windsurfapi-macos-x64"
fi
[ -f "$EXE" ] || EXE="$SCRIPT_DIR/windsurfapi-macos-arm64"
[ -f "$EXE" ] || { echo "Executable not found. Put windsurfapi-macos-* in $SCRIPT_DIR first" >&2; exit 1; }

xattr -d com.apple.quarantine "$EXE" 2>/dev/null || true
chmod +x "$EXE"

PID_FILE="$SCRIPT_DIR/windsurfapi.pid"
LOG_FILE="$SCRIPT_DIR/windsurfapi.log"

if [ -f "$PID_FILE" ]; then
  OLD_PID=$(cat "$PID_FILE")
  if kill -0 "$OLD_PID" 2>/dev/null; then
    echo "WindsurfAPI is already running (PID $OLD_PID). To restart it, run ./stop.sh first."
    exit 0
  fi
  rm -f "$PID_FILE"
fi

echo "Starting WindsurfAPI ($(basename "$EXE")) ..."
nohup "$EXE" >> "$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"
echo "Started in the background, PID $(cat "$PID_FILE"), log: $LOG_FILE"
echo "Dashboard: http://127.0.0.1:3003/dashboard"
