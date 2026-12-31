# WindsurfAPI supervisor loop.
# Runs `node src/index.js` and waits, then acts on the exit code: 75/0 restart, others back off and then stop.
# Shared by start.ps1 (foreground), run.bat (foreground) and run.vbs (hidden background).
#
# ⚠️ Exit codes mean the opposite of KiroStudio's (see README):
#   75 = self-update/dashboard Update asked for a restart (EX_TEMPFAIL)
#   0  = graceful shutdown (index.js exit(0), SSE drained; since K7 shutdown only drains and
#        does not write the pool back, the 30s dirty-flush keeps the pool state on disk current)
#   other non-zero = crash/startup error/port retries used up (index.js/server.js exit(1))
#
# Hard rule: wait for the child to exit completely before restarting, so two node processes never write accounts.json at once.
# Never use taskkill /F to "restart" (that is an outside writer; waiting for the child to exit means no overlapping writes).

$ErrorActionPreference = 'Stop'
# Print as UTF-8, otherwise non-ASCII log text is garbled in windows using another code page.
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

# Project root = two levels above this script (deploy/windows/ -> root). config.js finds
# .env/data files from its module path (ROOT=resolve(__dirname,'..')); cwd must be the root for git/self-update.
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Root

$LogDir = Join-Path $Root 'logs'
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
$PidFile = Join-Path $LogDir 'windsurfapi.pid'
# Required before spawning: missing ownership support must not silently publish
# a numeric-only ticket that cannot be safely stopped.
Import-Module (Join-Path $PSScriptRoot 'ownership.psm1') -Force -ErrorAction Stop
$Date = Get-Date -Format 'yyyy-MM-dd'
$SupLog = Join-Path $LogDir "supervisor-$Date.log"

# DEVIN_CONNECT is required (language_server is Linux/macOS only). Only set the default when it is unset;
# never override the user's value (config.js: environment variables win over .env).
if (-not $env:DEVIN_CONNECT -and -not $env:DEVIN_ONLY) { $env:DEVIN_CONNECT = '1' }
if (-not $env:LOG_LEVEL) { $env:LOG_LEVEL = 'info' }

function Write-Sup([string]$msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Write-Host $line
  Add-Content -Path $SupLog -Value $line -Encoding UTF8
}

$MaxCrashLoop = 5
$crashStreak = 0

Write-Sup "supervisor start (root=$Root)"

while ($true) {
  # Raw stdout/stderr must go to disk: the app's JSONL log has neither the startup banner nor
  # fatal console.error output from before the logger starts. The child gets its own node log,
  # separate from the supervisor's Write-Sup records (otherwise stdout redirection truncates the
  # shared file and app output overwrites them, a flaw of the old Start-Process approach).
  $nodeOut = Join-Path $LogDir "node-$Date.log"

  # Important: use [Diagnostics.Process], not Start-Process -PassThru. With
  # -RedirectStandardOutput to a file, the latter returns $null for $proc.ExitCode (a known
  # Windows PowerShell bug), so 75/0 would all land in the crash branch and both live update and
  # graceful restart would break. .NET Process has a reliable ExitCode and gives the PID for the
  # pidfile (stop.ps1/status.ps1 need it). stdout/stderr are drained to the node log
  # asynchronously, so a full pipe cannot block the child (a classic deadlock) and the
  # "wait for exit, then restart" rule still holds.
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'node'
  $psi.Arguments = 'src/index.js'
  $psi.WorkingDirectory = $Root
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  $sink = { if ($EventArgs.Data -ne $null) { Add-Content -Path $Event.MessageData -Value $EventArgs.Data -Encoding UTF8 } }
  $so = Register-ObjectEvent -InputObject $proc -EventName OutputDataReceived -Action $sink -MessageData $nodeOut
  $se = Register-ObjectEvent -InputObject $proc -EventName ErrorDataReceived  -Action $sink -MessageData $nodeOut
  [void]$proc.Start()
  $proc.BeginOutputReadLine()
  $proc.BeginErrorReadLine()

  $pidTicket = $null
  try {
    $creationRow = Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.Id)" -ErrorAction Stop
    if (-not (Test-StartedProcessCimIdentity $proc $creationRow)) { throw 'Child CIM identity unavailable' }
    $pidTicket = Set-WindsurfApiPidMeta -LogDir $LogDir -ProcessId $proc.Id -CreationTimeUtc $creationRow.CreationDate -Root $Root -Mode 'source'
  } catch { Write-Sup "PID ticket unavailable; child remains supervised: $($_.Exception.Message)" }
  Write-Sup "node started pid=$($proc.Id)"

  $proc.WaitForExit()
  $code = $proc.ExitCode
  try { [void](Remove-WindsurfApiPidArtifacts -LogDir $LogDir -ExpectedTicket $pidTicket) } catch { }
  # Unregister the event subscriptions so they do not leak across loops.
  Unregister-Event -SourceIdentifier $so.Name -ErrorAction SilentlyContinue
  Unregister-Event -SourceIdentifier $se.Name -ErrorAction SilentlyContinue
  $proc.Dispose()
  Write-Sup "node exited code=$code"

  if ($code -eq 75) {
    # Self-update/dashboard Update: restart and reset the crash count.
    $crashStreak = 0
    Write-Sup 'exit 75 (self-update/restart requested) -> restarting'
    Start-Sleep -Milliseconds 1000
    continue
  }
  elseif ($code -eq 0) {
    # Graceful shutdown. A real Ctrl-C or closed window also ends this supervisor, so it never gets
    # here; this interruptible wait is only a fallback (for example the program calling exit(0) itself).
    $crashStreak = 0
    Write-Sup 'exit 0 (graceful) -> restarting after 2s (Ctrl-C to stop)'
    Start-Sleep -Seconds 2
    continue
  }
  else {
    # Crash/startup error/port retries used up. Back off, and stop after MaxCrashLoop in a row.
    $crashStreak++
    if ($crashStreak -ge $MaxCrashLoop) {
      Write-Sup "CRASH LOOP: $crashStreak consecutive non-zero exits (last=$code). Stopping."
      Write-Host ''
      Write-Host '============================================================' -ForegroundColor Red
      Write-Host " WindsurfAPI exited abnormally $crashStreak times in a row. The supervisor loop has stopped." -ForegroundColor Red
      Write-Host " Latest log: $SupLog" -ForegroundColor Red
      Write-Host '============================================================' -ForegroundColor Red
      if (Test-Path $outLog) { Write-Host '--- end of log ---'; Get-Content $outLog -Tail 30 }
      break
    }
    $backoff = [Math]::Min(2 * $crashStreak, 10)
    Write-Sup "non-zero exit (code=$code), crashStreak=$crashStreak -> backoff ${backoff}s"
    Start-Sleep -Seconds $backoff
    continue
  }
}

# Each exited child cleaned only its own receipt above; never delete a new run.
Write-Sup 'supervisor stopped'
