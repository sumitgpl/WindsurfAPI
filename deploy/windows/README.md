# WindsurfAPI — running in the background on Windows

Runs the gateway hidden in the background on Windows, starts it at sign-in and restarts it after a crash, with no dependencies (only `schtasks` + `wscript` + PowerShell). It does not touch `src/`; it is only a start and supervision layer around it.

## Ways to run it

**A. Single exe (works out of the box, no Node needed)**, similar to KiroStudio's `kirostudio.exe`.
Download `windsurfapi.exe` from [GitHub Releases](https://github.com/dwgx/WindsurfAPI/releases) (CI's Windows runner packages one for every `v*` tag and smoke-tests that it starts and serves the dashboard), put it in any empty folder and double-click it:
  - Built-in defaults: `DEVIN_CONNECT=1` (pure HTTP path, no need for the Linux-only language server), `HOST=127.0.0.1` (this machine only, not visible on your network), `PORT=3003`.
  - **All state goes into the `Windsurf_data/` folder next to the exe** (accounts.json / stats / logs), separate from the read-only snapshot inside the program. To use another place, set `DATA_DIR=` in the `.env` next to the exe.
  - **The first run opens** `http://127.0.0.1:3003/dashboard` automatically (later starts do not; `WINDSURFAPI_NO_OPEN=1` turns it off).
  - If there is no `API_KEY` / `DASHBOARD_PASSWORD` next to the exe on the first run, it **generates strong random values**, writes them to `.env` in the same folder and prints them once in the console. Later starts reuse them, so you do not need to write them yourself. To choose your own, change them in `.env`.
  - Closing the window stops it. To update, replace the exe with the new one; `Windsurf_data/` and `.env` stay as they are.
  - **Verify the signature before running** (since v3.10.0): every asset has a cosign keyless signature. Download the exe, `SHA256SUMS` and the matching `.sig` / `.pem` / `.sigstore.json` files into one folder, verify with `cosign verify-blob --bundle ...` as described in [docs/RELEASE-SIGNING.md](../../docs/RELEASE-SIGNING.md), then compare `Get-FileHash` with the verified list. The exe reads `.env` and `accounts.json` from its own folder, so do not run an unverified download.

**B. Source + scripts (needs Node 22.13+, no npm dependencies)**: best for development and self-update, `git pull` gets the latest code.
Double-click `start.bat` (see below). It creates `.env`, prints the keys and enters the foreground supervisor loop.

**C. System tray (recommended, no black window)**: double-click `tray.vbs`. An icon appears in the system tray at the bottom right, with this right-click menu: Open dashboard / Copy dashboard password / Copy API key / Status / Restart / Exit.
`tray.ps1` **picks its mode automatically**: with `windsurfapi.exe` in the same folder it starts the single exe (no dependencies, no Node); otherwise it starts `node src\index.js` (source mode). The `windsurfapi-windows.zip` built by CI contains the exe and the tray scripts in one folder: unzip it and double-click `tray.vbs`. `.env`/`logs` go into the script (exe) folder, the same as `dirname(process.execPath)` in `config.js`, so keys and data stay together. The tray has built-in crash supervision (exit codes 75/0 restart; 5 abnormal exits in a row stop it and show a message).

## Quick start (from source)

1. **First-run setup**: double-click `start.bat`. It:
   - checks for Node ≥ 22.13
   - creates the project `.env` (UTF-8, no BOM), safe to repeat, and fills in missing keys: `PORT=3003`, `HOST=127.0.0.1`, strong random `API_KEY` / `DASHBOARD_PASSWORD`, `DEVIN_CONNECT=1`
   - prints both keys and the dashboard address `http://127.0.0.1:3003/dashboard`
   - enters the foreground supervisor loop (Ctrl-C stops cleanly, best for first-time debugging)
2. **Sign in to the dashboard**: open `http://127.0.0.1:3003/dashboard`, sign in with the printed `DASHBOARD_PASSWORD` and add a Windsurf/Devin session token on the Accounts page.
3. **Start automatically in the background**: `install-task.bat` registers a scheduled task that runs at sign-in as a hidden, detached process. After that, `status.bat` shows the status, `stop.bat` stops it and `uninstall-task.bat` removes it.

## Scripts

| Script | Purpose |
|---|---|
| `start.bat` / `start.ps1` | First-run setup (creates `.env` + keys) + foreground supervisor loop |
| `run.ps1` | The supervisor loop itself (exit code handling + pidfile + log output) |
| `run.bat` | With an existing `.env`, goes straight to the foreground supervisor loop |
| `run-background.bat` / `run.vbs` | Hidden background run, once (registers no task, does not survive a reboot) |
| `install-task.bat` / `install-task.ps1` | Registers the scheduled task that starts at sign-in (the main background method) |
| `uninstall-task.bat` | Removes the scheduled task |
| `stop.bat` / `stop.ps1` | Stops it (gracefully first, `/F` after a timeout). Bound to ownership: only touches a supervisor whose command line starts a script from this folder and a node process of the matching generation; a reused PID or a script of the same name elsewhere is never touched |
| `ownership.psm1` | Helper module for ownership checks (pure functions): supervisor selection, generation check, pidfile metadata, shared by stop/run/tray |
| `status.bat` / `status.ps1` | Status (RUNNING/STOPPED + PID + port + end of the log) |
| `restart.bat` | Restarts |
| `update.bat` | `git pull --ff-only` for new code (interpreted, files are not locked, no need to stop first) |
| `tray.vbs` / `tray.ps1` / `tray.bat` | System tray (two modes: starts the exe when it is in the same folder, otherwise node) + right-click to copy the password/API key |
| `gen-icon.ps1` / `windsurfapi.ico` | The W wave tray icon (generator script + result) |

## Exit codes (⚠️ the opposite of KiroStudio)

| Exit code | Meaning | What the supervisor does |
|---|---|---|
| **75** | Self-update/dashboard Update asked for a restart (`EX_TEMPFAIL`) | Restarts, resets the crash count |
| **0** | Graceful shutdown (Ctrl-C/SIGTERM, SSE drained + state saved) | Restarts after a short, interruptible wait (a real Ctrl-C also ends the supervisor, so it never gets that far) |
| **1**/other | Crash / startup error / port retries used up | Restarts with backoff; after 5 in a row it stops, shows a red box and prints the end of the log |

Do not copy KiroStudio's "0 = restart" loop: in this project **75** is the "please restart me" signal, and missing it leaves the dashboard Update button stuck.

## Windows notes

### What the stop command will touch

`stop.ps1` only recognises the forms this repository's launchers really use: this installation's absolute `run.ps1` / `start.ps1` / `tray.ps1` after PowerShell `-File`, and this installation's absolute `run.vbs` / `tray.vbs` under WScript/CScript. Any `-Command`, encoded command, relative path, or path mentioned inside a file is not proof of ownership. The scheduled task must have exactly one Exec action, in which WScript/CScript really runs this installation's `run.vbs`; a task with the same name or a matching piece of an argument is not enough to stop it.

The child process ticket keeps the original single-line number in `windsurfapi.pid`, and `windsurfapi.pid.meta` records the PID, the CIM creation time, the installation root, source/exe mode and a unique receipt. Publishing and re-checking both use the exact `Win32_Process.CreationDate` value, with no three-second tolerance. Missing, damaged, wrong-root or wrong-mode metadata does not fall back to guessing from the parent PID. Old number-only tickets need a manual check; the next normal start writes the new format.

The three scripts share one `windsurfapi.pid.lock` to serialise publishing, reading and conditional cleanup of tickets. Cleanup only deletes the complete receipt it captured itself and keeps a new ticket from a concurrent start. After sending `/F`, the target must be confirmed gone; if the query fails or it is still running, success is not reported and the ticket is not deleted. The tray also refuses to start a second instance until it has confirmed that the original Process object has exited.

Limits: on Windows there is still a very short non-atomic window between the CIM query and the `Stop-Process` / `taskkill` sent by numeric PID, and querying a scheduled task and `/end` are not one atomic operation either. This design narrows and checks the window around each action; it does not claim an atomic identity binding at operating system level. The lock only coordinates these launcher scripts and does not protect against an outside program changing the files directly. The Windows package must include `ownership.psm1`; without it the launcher reports an error before starting anything.

- **`.env` is written as UTF-8 without a BOM** (`start.ps1` uses `UTF8Encoding($false)`). `.trim()` in `config.js` happens to strip a BOM from the first key, but no BOM is the rule. All `.bat` files are ASCII.
- **`HOST=127.0.0.1` is required**: the default `0.0.0.0` with an empty `API_KEY` is locked (fail-closed), so it looks started but returns 401.
- **`DEVIN_CONNECT=1` is required**: language_server is Linux/macOS only; without the setting the dashboard opens but every completion fails silently.
- **`accounts.json` is written atomically**: `taskkill /F` does not truncate it (tmp+rename), but a graceful stop is better (it saves the pool state and drains running requests). The supervisor **waits for the child to exit completely before restarting** and never uses `/F` to "restart".
