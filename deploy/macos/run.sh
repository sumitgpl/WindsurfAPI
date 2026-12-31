#!/usr/bin/env bash
# WindsurfAPI — start in the foreground on macOS (run in Terminal, logs print here)
# For the arm64 (Apple Silicon) and x64 (Intel) single-file executables.
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# Pick the executable for this architecture
ARCH="$(uname -m)"
if [ "$ARCH" = "arm64" ]; then
  EXE="$SCRIPT_DIR/windsurfapi-macos-arm64"
else
  EXE="$SCRIPT_DIR/windsurfapi-macos-x64"
fi

if [ ! -f "$EXE" ]; then
  # Fall back to the other architecture (an x64 binary runs on arm64 through Rosetta 2)
  ALT_EXE="$SCRIPT_DIR/windsurfapi-macos-arm64"
  [ "$ARCH" = "arm64" ] && ALT_EXE="$SCRIPT_DIR/windsurfapi-macos-x64"
  if [ -f "$ALT_EXE" ]; then
    echo "Note: $(basename "$EXE") not found, trying $(basename "$ALT_EXE") (through Rosetta 2)"
    EXE="$ALT_EXE"
  else
    echo "Error: windsurfapi-macos-arm64 or windsurfapi-macos-x64 not found." >&2
    echo "Put the executable for your architecture in $SCRIPT_DIR" >&2
    exit 1
  fi
fi

# Remove the Gatekeeper quarantine flag (needed on first run, otherwise macOS says it cannot verify the developer)
xattr -d com.apple.quarantine "$EXE" 2>/dev/null || true
chmod +x "$EXE"

exec "$EXE" "$@"
