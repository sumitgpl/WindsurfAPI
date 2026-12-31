# WindsurfAPI — macOS package (no installation needed)

## Build it yourself (optional)

CI builds the binaries in the package. To build on your own machine (Apple Silicon):

```bash
npm i --no-save esbuild@0.28.1 @yao-pkg/pkg@6.21.0   # build-time only, the runtime still has no dependencies
npm run build:exe:macos          # → dist-macos/windsurfapi-macos-arm64
npm run smoke:exe                # startup check: /health and /dashboard must both return 200
```

On an Intel Mac use `npm run build:exe:macos-x64`. `smoke:exe` is the same script CI uses
(`scripts/exe-boot-smoke.mjs`). `pkg` can exit with 0 and still produce a broken binary (a problem in
the ESM→CJS bundle or a missing `pkg.assets` entry only shows at runtime), so the test is whether it
starts and serves requests.

## Files

| File | Purpose |
|---|---|
| `windsurfapi-macos-arm64` | Apple Silicon (M1/M2/M3/M4) build |
| `windsurfapi-macos-x64` | Intel Mac build |
| `run.sh` | Start in the foreground (logs in the terminal window) |
| `run-background.sh` | Start in the background (keeps running after the terminal closes) |
| `stop.sh` | Stop the background process |
| `install-launchd.sh` | Start automatically at login (LaunchAgent) |
| `uninstall-launchd.sh` | Remove the automatic start |

## Getting started

### 1. Remove the quarantine flag (needed the first time)

macOS quarantines executables downloaded from the internet. Before the first run:

```bash
xattr -d com.apple.quarantine windsurfapi-macos-arm64   # Apple Silicon
# or
xattr -d com.apple.quarantine windsurfapi-macos-x64     # Intel Mac
```

The scripts do this for you, so you can also just run a script.

### 2. Ways to start

**Foreground (see the log):**
```bash
chmod +x run.sh && ./run.sh
```

**Background (keeps running after the terminal closes):**
```bash
chmod +x run-background.sh stop.sh && ./run-background.sh
```

**At login (LaunchAgent):**
```bash
chmod +x install-launchd.sh && ./install-launchd.sh
```

### 3. First start

The first run automatically:
- generates a random `API_KEY` and `DASHBOARD_PASSWORD` and writes them to `.env`
- opens the browser at `http://127.0.0.1:3003/dashboard`
- is ready to use once you paste a Devin session token in the dashboard

`.env` sits next to the executable and is reused after a restart.

### 4. Logs

```bash
tail -f windsurfapi.log
```

## Notes

- **Not code signed**: Apple has not notarised this binary, so Gatekeeper says it cannot verify the developer. The scripts handle this (`xattr -d com.apple.quarantine`), or right-click → Open.
- **Data folder**: `Windsurf_data/` next to the executable holds the account pool and statistics.
- **This machine only**: binds to `127.0.0.1` by default and is not visible on your network. To open it up, set `HOST=0.0.0.0` in `.env` together with a strong `API_KEY`.
