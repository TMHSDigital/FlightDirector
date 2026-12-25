# Developing FlightDirector

How to build, run, and release FlightDirector from source, how it works inside, and where it keeps its data. [`CONTRIBUTING.md`](../CONTRIBUTING.md) is the short version for outside contributors.

## Develop

```powershell
git clone https://github.com/TMHSDigital/FlightDirector.git
cd FlightDirector
pnpm install
pnpm hooks:install          # once per clone: pre-push runs gitleaks (install it with winget) and pnpm verify

pnpm dev                    # daemon + UI (Vite, hot reload) + Electron

# Optional: start flights in these folders on launch (separate with ;)
$env:FD_DEV_CWD = 'C:\path\to\repo-a;D:\path\to\repo-b'
pnpm dev

# Optional: run beside the installed app, with its own data in %APPDATA%\FlightDirector-dev
$env:FD_PROFILE = 'dev'
pnpm dev
```

`pnpm dev` sets two variables of its own: `FD_UI_URL` (the Vite server Electron loads instead of the built UI, an http URL on this machine) and `FD_DEV_NONCE` (a random value Vite serves back, checked before Electron loads that server, so another program on the port is never given the daemon's token). The installed app ignores `FD_UI_URL`, `FD_PROFILE`, and `FD_DEV_CWD`; `FlightDirector.cmd` clears `FD_UI_URL` and `FD_DEV_CWD` and keeps `FD_PROFILE`. `pnpm logs` reads the dev profile's logs when `FD_PROFILE` is set, and says which folder it read.

Electron main starts the daemon with a few variables of its own, which you never set: `FD_DATA_DIR` (the app's data folder, `%APPDATA%\FlightDirector` or the profile's), `FD_UI_DIR` (the built UI, which the phone listener serves), `FD_APP_VERSION` (for Copy diagnostics), and, after a crash, `FD_PREVIOUS_RUN` (how the last run ended). The daemon passes none of them on to a flight.

The dev app and the installed app share `%APPDATA%\FlightDirector` unless `FD_PROFILE` is set, so without it a dev build exits while the installed app is running (it says so in the console) and the installed window comes forward.

## Run from source, and a desktop shortcut

```powershell
git clone https://github.com/TMHSDigital/FlightDirector.git
cd FlightDirector
.\FlightDirector.cmd
```

Or double-click **`FlightDirector.cmd`** in the repo folder. It installs dependencies from the lockfile (quick when nothing changed, so a pull that changes them needs nothing more), builds (a few seconds), and opens the app. For a desktop icon, right-click the file and choose **Send to > Desktop (create shortcut)**.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Builds the Node packages, starts the Vite dev server, and launches Electron. |
| `pnpm test` | Runs the Vitest suite. Needs `git`; never needs `claude` or `gh`. |
| `pnpm coverage` | The Vitest suite with v8 coverage: a summary, and an HTML report in `coverage\`. Not part of `pnpm verify`. |
| `pnpm lint` / `pnpm format` | Biome check, or check and fix. |
| `pnpm typecheck` | `tsc --noEmit` in every workspace. |
| `pnpm build` | Compiles every workspace. |
| `pnpm package` | Builds `release\dist\FlightDirector Setup <version>.exe` (NSIS) and `update.json`. Not part of `pnpm verify`. |
| `pnpm update-app [x.y.z]` | Verify, run `pnpm audit` (it stops on an advisory not accepted in `scripts/audit-check.mjs`; see [`CONTRIBUTING.md`](../CONTRIBUTING.md)), bump the patch version (or set the higher version given), and commit and tag it. `git push --follow-tags` then starts the Release workflow. |
| `pnpm publish-release` | Create the version's GitHub release from its changelog section, with the installer and `update.json` attached. The Release workflow runs it; by hand only if the workflow cannot. |
| `pnpm icons` | Redraw the app and tray icons into `apps/desktop/assets` (they are drawn in code; the results are committed). |
| `pnpm brand` | Redraw the mark, lockup, README banner, and social card into `docs/brand` (rendered with Electron; needs Windows for the Bahnschrift wordmark). |
| `pnpm privacy` | The privacy check alone (`scripts/privacy-check.mjs`): no real email address or home folder in a tracked file. Part of `pnpm verify`. |
| `pnpm verify` | Lint, the privacy check (no real email address or home folder in a tracked file), typecheck, test, and build, stopping at the first failure. Run before every commit. |
| `pnpm site` | Build the website into `_site` (`scripts/site-build.mjs`) and preview it at `http://127.0.0.1:4321`. The pages are in `site/`; the guide's are made from `docs/GUIDE.md` and What's new from `CHANGELOG.md`. Keep `site/` in step with the README. |
| `pnpm logs` | Read a detailed-logging trace (Settings, Logs) as a timeline, filtered by flight, area, level, or time. |
| `pnpm demo` | After `pnpm build`: an isolated FlightDirector with demo repos in a temp folder and a stand-in for `claude`. It never touches your own data or a running app. |
| `pnpm demo:drive` | The scripted tour of that demo (a mission, flights, then the Assistant), for recordings. Starts its own instance if none is running. |
| `pnpm demo:shots` | Retake the README screenshots in `docs/images` (the mission's, the flights', the Assistant's, and the phone's) from a fresh demo instance. Look at each before committing. |
| `pnpm demo:media` | Retake the GIFs and the trailer in `docs/images`, and the trailer's captions in `site/`, from one recorded tour (needs ffmpeg). `pnpm demo:media trailer.mp4` retakes only that. Look at each before committing. |
| `pnpm demo:load` | After `pnpm build`: how many flights at once (`pnpm demo:load 10 50 100`): time to working and done, memory, and the page's long tasks. With the stand-in, so not real sessions' memory. |
| `pnpm e2e` | After `pnpm build`: a smoke test of the real app with the stand-in. Three flights must reach done; two stop for a permission on the way, one allowed and one denied on its card, and each tile must show the answer it got. A fourth flight, started after them, asks a question menu, which must be answered on its question card and its turn then finish. Then a mission on orders-api must be planned, approved, and landed with `main` moved fast-forward, and the Assistant at Limited must answer from the board. A failure prints the end of the instance's daemon.log. Not part of `pnpm verify`; CI runs it on every push to `main`, every pull request, and nightly (`e2e.yml`, which keeps a failed run's logs as an artifact), and the Release workflow runs it before it packages. |

## How it works

```
+-------------------+        spawns / stops        +---------------------------+
|  Electron main    | ---------------------------> |  Daemon (Node)            |
|  windows, tray,   |                              |  owns every PTY           |
|  toasts, hotkeys, | <------ HTTP + WebSocket --> |  flight state + status    |
|  updates          |                              |  persistence              |
+---------+---------+        127.0.0.1 + token     |  hook receiver            |
          | preload                                |  git queries, worktrees   |
+---------v---------+                              +-------------+-------------+
|  Renderer (React) | <------- WebSocket ----------------------- |
|  board, tiles,    |                                            |
|  side panel       |                              +-------------v-------------+
+-------------------+                              |  claude, one per flight   |
                                                   |  hooks POST to daemon     |
                                                   +---------------------------+
```

- **The daemon is the source of truth.** It owns every terminal (through `node-pty`) and mirrors each one into a headless xterm. The UI can be closed, reloaded, or crash without touching a flight; a window that cannot be drawn says what failed and offers **Reload**. When a tile reattaches, it gets a serialized snapshot and then live output, so nothing is lost or repeated.
- **Status comes from Claude Code hooks, not screen scraping.** Each flight starts with `claude --settings <generated file>`, whose hooks POST every event straight to the daemon over HTTP (`SessionStart`, which has no HTTP hook, through one `curl`). No other helper process runs per event, and the file holds no secrets. Your global `~/.claude/settings.json` is never modified.

| Event | Flight status |
| --- | --- |
| PTY spawned | `starting` |
| First `SessionStart` | `idle` (later ones, after `/clear`, a resume, or compaction, change nothing) |
| `UserPromptSubmit` | `working` |
| `PermissionRequest` (Claude is about to show a permission prompt for a call) | `needs-you` (raises Houston) |
| `Notification` (permission prompt, or an MCP server asking for input) | `needs-you` (raises Houston) |
| `Notification` (`agent_needs_input`, the terminal waits on you for something of Claude Code's own, such as a notice to accept) | `needs-you`, if the flight was working (#547) |
| `Notification` (`idle_prompt`, Claude's prompt has waited about a minute) | `done`, if the flight was still working or needed you (before Claude Code 2.1.335, a turn you interrupted with Esc sends neither `Stop` nor `Interrupt`), unless a question is still open, which stays `needs-you` (#573) |
| `Interrupt` (a turn ended without a `Stop`: Esc, a permission declined, a rewind) | `idle` if you stopped it, otherwise `done`, if the flight was working or needed you (#547) |
| `PreToolUse` for `AskUserQuestion` (Claude asks you a question) | `needs-you` (raises Houston) |
| The call that waited runs or fails, or its batch of calls ends | `working`, once no call of the flight still waits on you |
| `Stop` while a background subagent or shell it started still runs | `background`: not done yet, since Claude starts a turn by itself when that work finishes |
| `Stop` with a schedule set (`/loop`, a wakeup, or a cron) | `scheduled`: waiting, and Claude starts its next turn by itself |
| `Stop` | `done` until you look at it, then `idle` |
| **Continue at...** set for a flight the usage limit stopped | `paused` until the continue is typed |
| PTY exits 0 / non-zero | `exited` / `error` |
| **Stop** in the flight list | `exited` (shown as stopped, and resumable) |

## Where data lives

Everything FlightDirector keeps is in `%APPDATA%\FlightDirector`:

| File | What it holds |
| --- | --- |
| `layouts.json` | The last board, saved layouts, the side panel's width and view, the flight list's width, sort, dragged order, and whether it is collapsed, and whether diffs show inline and hide unchanged lines. |
| `flights.json` | Flights you can resume: folder, flags, name, color, worktree, and Claude session ID. Rewritten as flights change, so a crash or reboot loses nothing. |
| `settings.json` | Your hotkey changes, the terminal font size, whether a finished run raises a toast, what new missions start with, your goal templates (and the built-in ones you hid), your instructions for every Director, detailed logging, the Assistant's settings (whether it runs, its permission mode and model, Claude in Chrome, the level you last chose, your quick actions, and the last repeat), and, if you chose one, the folder for launch worktrees. |
| `repo-defaults.json` | Each repo's defaults from Settings, Repos, keyed by the repo's root. |
| `launches.json` | Your saved launches: each flight's name, folder, color, first prompt, options, and worktree branch. |
| `recent.json` | The last 10 folders flights were started in, newest first, for **Recent** in the sidebar. |
| `worktree-repos.json` | The repos FlightDirector made launch worktrees in, so Settings still lists those worktrees after their flights are closed. A repo is dropped once it has none left. |
| `missions.json` | Each mission: its goal, base branch, options, plan, approval, and who owns which file. The newest 100 ended missions are kept. |
| `missions\` | One log per mission (`<mission id>.jsonl`): every step from start to landing and cleanup. Kept after the mission ends. |
| `assistant.json`, `assistant\` | The Assistant's last Claude session, so it keeps its conversation, your answers about idle flights (Leave it, Ask me later), and the folder it runs in. |
| `assistant-log.jsonl` | Everything the Assistant did in the app, with the prompts it typed (secrets taken out). Past 4 MiB it starts again, and the one before is kept as `assistant-log.old.jsonl`. It stays on this machine. |
| `activity\` | Each flight's activity record, `<flight id>.jsonl`: the commands it ran, the files it edited, its turns, and how its permissions were decided, with secrets taken out; never a prompt, a reply, or a file's contents. At most 2 MB a flight, removed when the flight is closed, and off in Settings, Logs. |
| `window-state.json` | Where the board and the last pop-out were on screen, so they reopen there. |
| `last-update.json` | Written just before an update's installer runs: the version it ran from, the one it installs, and when, so the next start can say in `daemon.log` whether the update took. Removed at that start. |
| `data-version.json`, `newer-<version>\` | The version of FlightDirector that used the folder last. An older version drops what it does not know when it saves, so when the version starting is older, the daemon first copies every top-level `.json` into `newer-<version>\` (once) and says so in Settings, Logs: going back to that version, those copies hold what it kept. |
| `devices.json` | Device access: whether it is on, the phone listener's port, and each paired phone's name, tailnet login, and a hash of its token (never the token). |
| `app-acts.jsonl` | What connected apps passed on by voice, answers and requests: the last 500 lines or so, with what was read out and heard. |
| `connected-apps.json`, `app-keys.json`, `app-link.json` | Connected apps: whether it is on and each app's name and dates; each app's key, protected by Windows for your account; and, while it listens, the port. |
| `hooks\` | One settings file per running flight, holding only its hook URLs, and for a mission's flights and the Assistant one MCP config naming the daemon's MCP server. Neither holds a token. Removed when the flight exits. |
| `logs\` | `daemon.log` (and `daemon.old.log`, about 2 MB in all): the daemon's and the app's own messages and errors, including what an update did. With detailed logging on (Settings, Logs), or for the minutes of a **Record a bug** you started, also `trace-<run>.jsonl` (and `trace-<run>.<n>.jsonl` for each 20 MB after the first): every event, one per line, the last five runs kept (none older than 14 days) and at most 100 MB of each (about 500 MB in all); `pnpm logs` reads it, and **Delete traces** in Settings, Logs deletes them all. **Open logs folder** in Settings opens it. They hold folder paths and names, so for a bug report use **Copy diagnostics** beside it. |

A file that fails to load is kept beside it as `<name>.corrupt-<time>.json` instead of being overwritten, and what is still valid in it (settings, launches, layouts, resume offers) is kept. The daemon's token is never written to disk. Claude Code's own sessions and settings stay where Claude Code keeps them.

## Repo layout

```
apps/
  desktop/    Electron main and preload: windows, tray, toasts, hotkeys, pop-outs, updates, daemon supervisor
  ui/         React renderer: board, tiles, Files and Git panels, launches, switcher, list view, settings
packages/
  daemon/     PTYs, flight registry, hook receiver, git service, persistence, HTTP and WebSocket API
  shared/     Every daemon/UI message as a zod schema with inferred types; hotkey model
scripts/      dev runner, installer packaging, update-app release, icon and brand drawing, electron-builder config
  demo/       The demo harness: a stand-in claude, demo repos, the scripted tour, and the smoke test
docs/
  GUIDE.md           Using the app: status, permission cards, device access, every key
  DEVELOPING.md      This file
  SECURITY-MODEL.md  The full security model
  SPEC.md            The spec: v1, Constellation, the Flight Director, the Assistant, device access, and logging
  BRAND.md           The brand: mark, wordmark, Ops Black palette, and how to regenerate them
  brand/             Brand artwork (generated by pnpm brand)
  images/            README screenshots, demo GIFs, and trailer (demo projects; account details removed)
.githooks/    pre-push: gitleaks on the pushed commits, then pnpm verify
CHANGELOG.md         What changed in each release
FlightDirector.cmd   Double-click launcher for running from the repo
```

## Build the installer yourself

From a clone, build the installer with `pnpm package`, then run `release\dist\FlightDirector Setup <version>.exe`. It is the same installer the releases carry: it installs for your user only (no admin rights) and adds Start menu and desktop shortcuts. The installed app needs no repo, Node, or pnpm; it still needs Claude Code and Git for Windows. Like the releases' installer, it is not code-signed, so SmartScreen may warn.

## Updates and releases

The installed app updates itself from this repo's GitHub Releases. It reads them over plain HTTPS from GitHub, with no account, sign-in, or token. It looks at start, every hour, and when you choose **Check now** in Settings, and a newer release shows as **Update ready** at the bottom of the sidebar. **Restart to update** downloads that release's installer into a new private folder in temp, checks its size and SHA-512 against the release's `update.json`, quits (running flights are offered for resume), installs silently, and reopens.

To cut a release: move the notes under **Unreleased** in [`CHANGELOG.md`](../CHANGELOG.md) to a heading for the new version and commit that. Then run `pnpm update-app` on `main` with a clean working tree (it refuses any other branch). It runs `pnpm verify`, then `pnpm audit` (it stops on an advisory not yet accepted in `scripts/audit-check.mjs`, or when the audit cannot run, for example offline), bumps the patch version (0.1.1 to 0.1.2), or sets the version you give it (`pnpm update-app 1.0.0` for a minor or major release, which must be higher), commits that as `chore(release): 0.1.2`, and tags it `v0.1.2`. Push with `git push --follow-tags`: the tag starts the **Release** workflow, which builds the installer and `update.json` on GitHub's Windows runner from the tagged commit, attests their build provenance, and creates the GitHub release with that version's changelog section and both files attached, which is what installed apps update from. Anyone can check an installer with `gh attestation verify <file> --repo TMHSDigital/FlightDirector`.

## Contributing

The project is developed directly on `main` with small conventional commits (`feat:`, `fix:`, `docs:`, and so on). Every commit must pass `pnpm verify`, and the pre-push hook enforces it. User-facing changes get a line under **Unreleased** in [`CHANGELOG.md`](../CHANGELOG.md). Read [`CLAUDE.md`](../CLAUDE.md) for the architecture rules and conventions, and [`docs/SPEC.md`](SPEC.md) before any non-trivial change. [`CONTRIBUTING.md`](../CONTRIBUTING.md) is the short version for outside contributors, and everyone taking part follows the [code of conduct](../CODE_OF_CONDUCT.md).

## Stack

TypeScript (strict, ESM), pnpm workspaces, Electron, electron-builder, React, Vite, Zustand, node-pty, xterm.js, dockview, Monaco, zod, Vitest, Biome.

## Roadmap

| # | Milestone | State | Done when |
| --- | --- | --- | --- |
| M0 | Skeleton | Done | The daemon spawns one `claude` PTY; the UI renders it and accepts input. |
| M1 | Many flights + layouts | Done | N flights, dockview tiles, presets, saved layouts, hidden tiles reattach from snapshot. |
| M2 | Status + Houston | Done | Hook wiring, status badges, next-needs-you hotkey, toasts, tray dot. |
| M3 | Git panel | Done | Collapsible shared panel, changes, Monaco diff, commits, PR. |
| M4 | Launches + worktrees | Done | Saved and ad hoc launches in the UI, optional worktree creation. |
| M5 | Lifecycle | Done | Close vs Quit, daemon supervisor, resume after Quit, a crash, or a reboot. |
| | Pop-out windows | Done | A tile in its own window on another monitor, sharing the same daemon. |
| | Installer | Done | `FlightDirector Setup.exe` (NSIS) with a Start menu entry; no repo, Node, or pnpm needed. |
| | In-app updates | Done | Installed apps update from GitHub Releases (`pnpm update-app`, then a push; the Release workflow builds and publishes). |
| | Files view | Done | The focused flight's folder as a tree with git colors; files open in a simple editor. |
| | Extras | Done | Flight switcher, list view, per-flight mute, stop/resume/close single flights, rebindable hotkeys, tray counts. |
| | More extras | Done | Saved launch buttons, rename, Start again, one prompt to several flights, find in a tile, terminal font size, branch changes, Go to file, crash toasts, hooks-missing warning, worktree list in Settings, daemon log. |
| v1 | Daily driver | Done | Replaces an eight-editor-window workflow for a full week. |
| v2 | Constellation | Done (1.1.0) | Several flights on one repo: grouped launch, overlap warnings, conflict prediction, and a shared MCP board. |
| v3 | Flight Director | Done (1.4.0) | One flight leads a mission: plans the crew, starts members once you approve, enforces who owns which file, brings every permission to you, merges and tests the work, and lands it on your base branch. |
| v4 | The Assistant | Done (1.10.0) | One more Claude Code session that reads the whole board, answers what needs you, and runs flights and missions within limits, asking on a card past them; Full lets it act as you; quick actions repeat every few minutes (1.14.0). |
| v5 | Device access | Usable but unstable (1.13.0) | The board, terminals, permission cards, and the Assistant from a paired phone, over your own tailnet. |
