# Registers a scheduled task that starts WindsurfAPI at logon (hidden, detached process).
# No external dependencies: schtasks + wscript. /rl limited is enough (port 3003 needs no admin rights).
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$TaskName = 'WindsurfAPI'
$Vbs = (Resolve-Path (Join-Path $PSScriptRoot 'run.vbs')).Path
$Tr = "wscript `"$Vbs`""

# Delete an existing task first so this can be run again safely.
schtasks /query /tn $TaskName 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) {
  schtasks /delete /tn $TaskName /f | Out-Null
  Write-Host "Removed the old task $TaskName" -ForegroundColor Yellow
}

schtasks /create /tn $TaskName /sc onlogon /rl limited /tr $Tr /f
if ($LASTEXITCODE -eq 0) {
  Write-Host ''
  Write-Host "Scheduled task '$TaskName' registered: starts hidden in the background when you sign in to Windows." -ForegroundColor Green
  Write-Host 'To start it now without signing in again: run-background.bat' -ForegroundColor White
  Write-Host 'Manage it: status.bat shows the status, stop.bat stops it, uninstall-task.bat removes the task.' -ForegroundColor White
} else {
  Write-Host "Could not register the scheduled task (exit=$LASTEXITCODE)." -ForegroundColor Red
}
