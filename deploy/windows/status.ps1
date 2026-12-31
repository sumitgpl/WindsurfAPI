# WindsurfAPI status: RUNNING/STOPPED + PID + port + dashboard address + end of the log.
$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$LogDir = Join-Path $Root 'logs'
$PidFile = Join-Path $LogDir 'windsurfapi.pid'
$EnvPath = Join-Path $Root '.env'

# Read PORT from .env / the environment (do not hard-code it).
$port = $env:PORT
if (-not $port -and (Test-Path $EnvPath)) {
  foreach ($line in (Get-Content $EnvPath -Encoding UTF8)) {
    $t = $line.Trim()
    if ($t -match '^PORT\s*=\s*(\d+)') { $port = $Matches[1]; break }
  }
}
if (-not $port) { $port = '3003' }

$nodePid = $null
if (Test-Path $PidFile) { $nodePid = (Get-Content $PidFile -Raw).Trim() }
$alive = $nodePid -and (Get-Process -Id $nodePid -ErrorAction SilentlyContinue)

# Check whether the port is listening (works even when the pidfile is stale).
$portListening = $false
try {
  $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
  $portListening = [bool]($listeners | Where-Object { $_.Port -eq [int]$port })
} catch { }

Write-Host ''
if ($alive) {
  Write-Host "Status: RUNNING" -ForegroundColor Green
  Write-Host "PID:    $nodePid"
} elseif ($portListening) {
  Write-Host "Status: running, but the pidfile is missing or stale (port $port is listening)" -ForegroundColor Yellow
} else {
  Write-Host "Status: STOPPED" -ForegroundColor Red
}
$portState = if ($portListening) { 'listening' } else { 'not listening' }
Write-Host "Port:   $port ($portState)"
Write-Host "Dashboard: http://127.0.0.1:$port/dashboard"

$date = Get-Date -Format 'yyyy-MM-dd'
$supLog = Join-Path $LogDir "supervisor-$date.log"
if (Test-Path $supLog) {
  Write-Host ''
  Write-Host "--- last 15 lines of $supLog ---" -ForegroundColor DarkGray
  Get-Content $supLog -Tail 15 -Encoding UTF8
}
Write-Host ''
