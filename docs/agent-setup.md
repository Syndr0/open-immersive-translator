# Agent-Assisted Full Setup

This runbook lets an AI coding agent (Claude Code, Codex, Antigravity, WorkBuddy, DeepSeek Harness / `dsh`, Cursor, etc.) install and verify the complete **Open Immersive Translator** stack on the user's machine in one go:

- Local document reader & API (`http://127.0.0.1:8787`) with free Microsoft Translator ready immediately
- Built Chrome extension (`apps/extension/dist`)
- Local **MinerU** paper layout parser (`basic` tier: inline & display LaTeX formulas, figures, captions, footnotes, references, cropped tables)
- macOS menu-bar app packaged and installed into `/Applications` (on macOS)
- `immersive-translate` skill and local MCP server registration

## Safety and scope rules

Follow these rules strictly:

1. **Isolated environments only:** never install Python packages globally (`pip install` outside a venv is forbidden). Always put MinerU inside `<repo>/.venv-mineru`.
2. **Preserve user state and never solicit API keys:** never overwrite or delete existing `.data/` documents, `settings.json`, or API keys in `.env`. Never print existing secrets from `.env` or `settings.json`, and never ask the user to paste their API keys into chat—direct them to enter keys in the local reader's **Translation settings** UI instead.
3. **Scoped MCP file access:** never set `OIT_INPUT_ROOTS` to the entire home directory (`$HOME` / `%USERPROFILE%`). Restrict it to existing user document folders (`Downloads`, `Desktop`, `Documents`).
4. **Non-blocking launch:** never leave `npm start` or `npm run dev` hanging in the foreground.
5. **Run to completion:** execute all steps below end-to-end without stopping for routine confirmations, unless a required runtime (such as Node.js >= 22.13.0) is missing and cannot be activated from an existing version manager.

---

## Step 1: Locate or clone the repository and verify Node.js

1. Check whether the current directory is already this repository (`package.json` has `"name": "open-immersive-translator"`).
   - If yes, use the current directory as `<repo>`.
   - Otherwise, use `~/open-immersive-translator` (`%USERPROFILE%\open-immersive-translator` on Windows) as `<repo>`: if it already exists and is this repo, reuse it without discarding local files; otherwise run:
     ```sh
     git clone https://github.com/Syndr0/open-immersive-translator.git ~/open-immersive-translator
     ```
2. Verify `node -v` is **>= 22.13.0** and `npm` is available.
   - If the active Node is older, check if a newer Node 22+ is already installed via `nvm`, `fnm`, `mise`, `volta`, or Homebrew and use it.
   - If no Node >= 22.13.0 exists on the machine, pause and ask the user how they prefer to install Node 22 LTS before continuing.

## Step 2: Install Node dependencies, initialize `.env`, and build

From `<repo>`:

```sh
npm ci
cp -n .env.example .env
npm run build
```

On Windows PowerShell, copy `.env.example` to `.env` only when `.env` does not already exist:

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

Confirm both `apps/reader/dist/index.html` and `apps/extension/dist/manifest.json` exist.

## Step 3: Set up MinerU paper layout parser (`basic` tier)

MinerU `basic` tier extracts inline and display LaTeX math, figures, captions, footnotes, references, and cropped tables, and matches the backend's default `MINERU_TIER=basic` (~3.6x faster than `standard`).

Let `MINERU_BIN` be `.venv-mineru/bin/mineru-kit` (`.venv-mineru\Scripts\mineru-kit.exe` on Windows) and `MINERU_PY` be `.venv-mineru/bin/python` (`.venv-mineru\Scripts\python.exe` on Windows).

1. **Reuse if already ready:** if `MINERU_BIN` exists and the check below exits 0, skip installation and model download:
   ```sh
   ORT_DISABLE_TELEMETRY=1 .venv-mineru/bin/mineru-kit models verify --tier basic
   ```
2. **Create `.venv-mineru` and install `mineru` (Python 3.11–3.14):**
   - **Preferred (`uv`):** check `command -v uv`. If present (or if you can install user-space `uv` cleanly without `sudo`), run:
     ```sh
     uv venv --python 3.12 .venv-mineru
     uv pip install --python .venv-mineru/bin/python "mineru>=4.2,<5"
     ```
   - **Fallback (existing Python 3.11–3.14):** if `uv` is unavailable, locate `python3.12`, `python3.13`, `python3.11`, or `python3.14` and run:
     ```sh
     python3.12 -m venv .venv-mineru
     .venv-mineru/bin/pip install "mineru>=4.2,<5"
     ```
3. **Download and verify `basic` tier models:**
   ```sh
   ORT_DISABLE_TELEMETRY=1 .venv-mineru/bin/mineru-kit models download --tier basic
   ```
   - If Hugging Face fails, times out, or is unreachable, immediately retry with ModelScope:
     ```sh
     ORT_DISABLE_TELEMETRY=1 .venv-mineru/bin/mineru-kit models download --tier basic --source modelscope
     ```
   - Verify the downloaded models:
     ```sh
     ORT_DISABLE_TELEMETRY=1 .venv-mineru/bin/mineru-kit models verify --tier basic
     ```
4. **Enable MinerU in `.env`:**
   - Update only the `PARSER=` line in `<repo>/.env` to `PARSER=mineru` (append `PARSER=mineru` if absent). Keep `MINERU_TIER=basic` (or commented default) and preserve every other line in `.env`.
5. **Graceful fallback:** if MinerU cannot be installed (for example due to low disk space, missing Python/uv, or blocked downloads), do **not** abort the rest of setup. Leave `PARSER=basic` in `.env`, record the exact reason, and continue to Step 4 so the user still gets a working setup.

## Step 4: Install agent skills and register the local MCP server

1. Install the `immersive-translate` skill for Codex, Claude Code, Antigravity, `~/.agents/skills`, and (when installed) WorkBuddy, CodeBuddy and DeepSeek Harness (`dsh`):
   ```sh
   npm run install-skills
   ```
2. Build `OIT_INPUT_ROOTS` from the user's existing document folders (never use `$HOME` itself):
   - On macOS/Linux: join existing directories among `~/Downloads`, `~/Desktop`, `~/Documents` with `:` (using absolute paths).
   - On Windows: join existing directories among `%USERPROFILE%\Downloads`, `%USERPROFILE%\Desktop`, `%USERPROFILE%\Documents` with `;`.
3. Register the MCP server `open-immersive-translator` pointing to `<repo>/scripts/agent-service.mjs` for the agent running this setup (and any other detected local CLI agents below), **without** removing or overwriting other MCP servers:
   - **Codex** (if `codex` is installed; check `codex mcp list` first):
     ```sh
     codex mcp add open-immersive-translator \
       --env OIT_INPUT_ROOTS="<roots>" \
       -- node "<repo>/scripts/agent-service.mjs"
     ```
   - **Claude Code** (if `claude` is installed; check `claude mcp list` first):
     ```sh
     claude mcp add -s user open-immersive-translator \
       -e OIT_INPUT_ROOTS="<roots>" \
       -- node "<repo>/scripts/agent-service.mjs"
     ```
   - **WorkBuddy / CodeBuddy** (if `~/.workbuddy` or `~/.codebuddy` exists): merge the `open-immersive-translator` entry into `mcpServers` inside `~/.workbuddy/mcp.json` (and/or `~/.codebuddy/mcp.json`), keeping all other servers untouched:
     ```json
     {
       "mcpServers": {
         "open-immersive-translator": {
           "command": "node",
           "args": ["<repo>/scripts/agent-service.mjs"],
           "env": {
             "OIT_INPUT_ROOTS": "<roots>"
           }
         }
       }
     }
     ```
   - **DeepSeek Harness (`dsh`)** (if `~/.dsh` exists): merge an `@deepseek-ai/dsh-mcp-client` entry into the active profile's `~/.dsh/profiles/<profile>/cordis.patch.yml` (such as `web` or `desktop`) without overwriting existing entries:
     ```yaml
     - insert:
         - id: mcp-open-immersive-translator
           name: '@deepseek-ai/dsh-mcp-client'
           config:
             serverName: open-immersive-translator
             transport: stdio
             command: node
             args:
               - '<repo>/scripts/agent-service.mjs'
             env:
               OIT_INPUT_ROOTS: '<roots>'
     ```
   - **Antigravity / Cursor / other JSON-configured MCP hosts:** merge an `open-immersive-translator` entry into the host's MCP config JSON, keeping all other servers untouched:
     ```json
     {
       "open-immersive-translator": {
         "command": "node",
         "args": ["<repo>/scripts/agent-service.mjs"],
         "env": {
           "OIT_INPUT_ROOTS": "<roots>"
         }
       }
     }
     ```

## Step 5: Package and launch the app (non-blocking)

### On macOS

1. Package the menu-bar app:
   ```sh
   npm run desktop:package
   ```
2. Quit any currently running `Open Immersive Translator` app cleanly so the updated bundle and `.env` take effect:
   ```sh
   osascript -e 'tell application "Open Immersive Translator" to quit' 2>/dev/null || true
   ```
   If an older standalone local API process from this repo is still listening on port `8787` with stale `.env` settings, stop it so the freshly launched app starts it with the new `.env`.
3. Copy the built `.app` to `/Applications` using `ditto` (preserving macOS bundle metadata and symlinks):
   ```sh
   APP_SRC="$(find apps/desktop/release -maxdepth 2 -name 'Open Immersive Translator.app' -print -quit)"
   rm -rf "/Applications/Open Immersive Translator.app"
   ditto "$APP_SRC" "/Applications/Open Immersive Translator.app"
   ```
   - If `/Applications` is not writable (non-admin account), install into `~/Applications/Open Immersive Translator.app` instead and note that path in the final summary.
4. Launch the installed app in the background:
   ```sh
   open -a "/Applications/Open Immersive Translator.app"
   ```
   (or `open -a "$HOME/Applications/Open Immersive Translator.app"` if installed there).
5. Wait up to 30 seconds for `http://127.0.0.1:8787/api/health` to return HTTP 200.

### On Linux or Windows

The menu-bar desktop app is macOS-only. Start the local API detached (never in the foreground) so it keeps running after setup:

- **Linux:**
  ```sh
  mkdir -p .data
  nohup npm start > .data/api.log 2>&1 </dev/null &
  ```
- **Windows (PowerShell):**
  ```powershell
  New-Item -ItemType Directory -Force -Path .data | Out-Null
  Start-Process -FilePath "node" -ArgumentList "--import","tsx","services/api/src/index.ts" -WorkingDirectory "<repo>" -WindowStyle Hidden
  ```

Wait up to 15 seconds for `http://127.0.0.1:8787/api/health` to return HTTP 200.

## Step 6: Verify with `npm run doctor`

Run:

```sh
npm run doctor
```

- Every required check (`node`, `dependencies`, `reader-build`, `extension-build`, `api`, and `parser` when `PARSER=mineru`) must pass (`OK`) before finishing.
- If any check reports `FAIL`, diagnose and fix it, then re-run `npm run doctor`. (If MinerU fell back to `PARSER=basic` in Step 3, confirm `npm run doctor` exits 0 and explain the MinerU fallback clearly.)

## Step 7: Final handoff to the user

On macOS, optionally reveal the Chrome extension directory in Finder so the user can pick it right away:

```sh
open "<repo>/apps/extension/dist"
```

Then give the user a concise summary with:

1. **Document reader:** `http://127.0.0.1:8787` (and on macOS, note that **Open Immersive Translator** is now in `/Applications` and running in the menu bar — files can be dropped straight onto the menu-bar icon).
2. **Chrome extension (only manual step, ~10 seconds):**
   - Open `chrome://extensions`
   - Turn on **Developer mode**
   - Click **Load unpacked** and select `<repo>/apps/extension/dist`
3. **Active configuration & adding your own APIs:** report the active translation service (Microsoft Translator free works out of the box) and PDF parser status (`mineru` `basic` tier, or fallback note). Explain that to add **DeepSeek** or multiple custom OpenAI-compatible APIs (or use Codex CLI / Antigravity CLI), open `http://127.0.0.1:8787` → bottom-left service name → **Translation settings** → select **OpenAI-compatible API** (or click **Add API** to add more) → click the **DeepSeek** preset or enter a name and server URL → paste the API key → click **Test** and **Save** (every saved API then appears by name in the reader, extension and menu bar without editing `.env`).
4. **AI Agent workflow:** confirm the `immersive-translate` skill and MCP server are registered with the allowed folders (`OIT_INPUT_ROOTS`), note if a new chat/window is needed for MCP tools to appear, and show the one-line trigger: `immersive translate <file or folder>` / `沉浸式翻译 <file or folder>`.
