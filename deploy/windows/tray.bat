@echo off
REM WindsurfAPI - launch as a system-tray app (hidden, no console window).
REM Double-click this: a tray icon appears (right-click: open dashboard/status/restart/exit).
REM Delegates to tray.vbs so no black console lingers. ASCII-only by design.
wscript "%~dp0tray.vbs"
