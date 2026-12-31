#!/usr/bin/env bash
# WindsurfAPI — uninstall the macOS LaunchAgent (stops auto-start and removes the plist)
PLIST_ID="com.dwgx.windsurfapi"
PLIST_FILE="$HOME/Library/LaunchAgents/$PLIST_ID.plist"

if [ ! -f "$PLIST_FILE" ]; then
  echo "LaunchAgent plist not found. It may already be uninstalled."
  exit 0
fi

launchctl unload "$PLIST_FILE" 2>/dev/null || true
rm -f "$PLIST_FILE"
echo "✅ LaunchAgent stopped and uninstalled: $PLIST_ID"
