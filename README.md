<p align="center"><img src="docs/brand/banner.png" alt="FlightDirector" width="860"></p>

<p align="center">Run many Claude Code sessions side by side on Windows, or hand a goal to a Flight Director and let it run a crew of them for you.</p>

<p align="center"><a href="https://tmhsdigital.github.io/FlightDirector/">Website</a> · <a href="#quick-start">Quick start</a> · <a href="#missions-hand-over-a-goal">Missions</a> · <a href="#flights-your-own-sessions-side-by-side">Flights</a> · <a href="#the-assistant-ask-whats-going-on">Assistant</a> · <a href="#security-model">Security</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="docs/SPEC.md">Spec</a></p>

![A mission from start to finish: a goal is typed, the Flight Director proposes a crew of three, the plan is approved, the members work in their own tiles, one permission is allowed on its card, and the work lands on main.](docs/images/mission.gif)

*One goal in, tested work on your branch out. You approve the plan and answer the permissions; the Flight Director does the rest. (Demo projects, with a stand-in for Claude so the wait is short.) The [full trailer](docs/images/trailer.mp4) runs the mission, the flights tour, and the Assistant, in about a minute and a half.*

> Windows 10 and 11. The newest version is on the [latest release](https://github.com/TMHSDigital/FlightDirector/releases/latest), and what changed in each one is in the [changelog](CHANGELOG.md).

## Why

Running eight Claude Code sessions today means eight editor windows. Each one costs memory and screen space, and you keep checking them all to find the one that stopped to ask for permission. Most of your time goes on finding the window that needs you, not on the work.

FlightDirector puts them on one **board**. Each session is a **flight**: the real `claude` CLI in its own folder, with everything it normally has (slash commands, skills, your sign-in, permission modes). The board shows what every flight is doing, tells you the moment one needs you, and takes you there with one keystroke.

And when you would rather not run the sessions yourself, start a **mission**: say what you want done, and a Flight Director plans the work, runs a crew, and lands the result.

With many flights and missions going, ask the **Assistant**: one more Claude Code session that can see everything running, tells you what needs you, and starts, prompts, and stops flights for you within limits you set.

## Missions: hand over a goal

1. **Say what you want.** Pick a repo and write the goal, or start from one of twelve templates (a full audit, the open issues, a new feature, more tests, a check before going public, the docs, a security review, and more).
2. **Approve the plan.** The Flight Director reads the repo and proposes a crew: as few members as the goal needs, each with a task and the files it owns. Nothing starts until you approve, and only the plan you read is approved.
3. **Watch, or do something else.** Each member works in its own git worktree on its own branch. A member cannot edit a file another member owns. When one needs a permission, a card asks you, with the whole command in view.
4. **It lands.** The Director merges the crew's work, runs the tests, and moves your branch forward: fast-forward only, never pushed, and only when your checkout has no uncommitted changes. Then the crew's worktrees and branches are removed.
5. **Ask it anything.** The Director stays after landing, and every step is in the mission's log.

| | |
| --- | --- |
| ![The plan card in the mission view: three members, each with its task and the files it owns, and Approve and Change buttons](docs/images/mission-plan.png) | ![A permission card: the member api wants to run npm install refunds-kit, with Allow, Allow like this, and Deny, while its tile shows Claude's own prompt](docs/images/mission-permission.png) |
| **The plan.** Each member, its task, and its files. Approve it, or tell the Director what to change. | **A permission.** Who wants to run what. Only you can answer; no agent can. |

![The mission view after landing, beside a member's tile: the goal, the crew with each member's task and the files it owns, and the log, newest first, from the cleanup and the landing back to the members' turns](docs/images/mission-view.png)

**The mission view**: the goal, the crew, and a log of every step, kept after the mission ends. If a mission gets stuck, it says why, and you can resume its Director or abandon it.

## Flights: your own sessions side by side

![The board: four flights in tiles. billing-service needs you (red), with its permission card under Waiting on you at the top of the flight list, and the other three are working. The side panel shows the focused flight's Git view.](docs/images/board.png)

- **One board for every session.** 1, 2, 4, or 8 terminal tiles, or your own layout. Drag, split, and tab them, or pop one out to another monitor.
- **You always know who needs you.** A flight that stops to ask turns red and raises a Windows toast. `Ctrl+Alt+F12` jumps to the next one from any app.
- **Start a whole day's work in one click.** Saved launches start several flights at once, each with its own folder, prompt, and, if you like, its own git worktree and branch. **Save as launch...** turns flights already running into one.
- **Review without an IDE.** A file tree with git colors, a simple editor for quick fixes, and a read-only Git view with diffs (side by side or inline), commits, and pull request checks.
- **Close the window, keep the work.** Flights keep running in the tray. Quit stops them cleanly and offers to resume each one next time.
- **Sign in without a terminal.** A quiet line at the foot of the flight list says how long Claude Code's sign-in is good for, turns amber the day before it ends, and opens Claude Code's own sign-in in a tile when clicked. The app never sees a token.

<details>
<summary><b>See the board in motion, and more screenshots</b></summary>

![Demo: one flight from Recent, then a saved launch of four where one turns red and is allowed on its card, and the Git view with the diff of a worktree flight's change.](docs/images/demo.gif)

| | |
| --- | --- |
| ![Files view: the flight's folder as a tree with git colors, and a changed file open in the editor in a tile](docs/images/files.png) | ![Git panel: the worktree flight's branch, changes, and commits, with the diff of a changed file open beside the flight's terminal](docs/images/git.png) |
| **Files**: the focused flight's folder with git colors. Click a file to open it in a simple editor; `Ctrl+S` saves. | **Git**: branch, changes, and commits. Click a change for a read-only diff beside the flight's terminal. |
| ![The same diff shown inline with Hide unchanged on: 27 unchanged lines folded away, leaving the dark theme the flight added](docs/images/diff-inline.png) | ![Launch opened from Save as launch... on the mobile-app row: its folder, color, worktree branch flight/dark-mode from main, and the name Dark mode ready to save](docs/images/save-launch.png) |
| **Inline, hide unchanged**: a narrow tile shows one column, and a long file only its changes. Both are remembered. | **Save as launch...**: flights already running become a saved launch, with their folders, names, colors, and branches. |

![List view beside the side panel: every flight with its status, the start of its last message, its turns, and its actions](docs/images/list.png)

**List view** (`Ctrl+Alt+L`): every flight at a glance, most urgent first, with the permission message when one is blocked, or the start of Claude's last message when a run has finished, and what each flight is doing: the tool its turn is on, how long the turn has run, and its turns so far.

The screenshots and demos use demo projects. Claude Code's account line (plan and organization) is removed from them.

</details>

## The Assistant: ask what's going on

![The Assistant in the list view: asked what needs me, it answers with what is on the board, then asks on a card before starting a flight with a looser permission mode, and the flight starts once allowed.](docs/images/assistant.gif)

The Assistant is one more Claude Code session, on by default, with its own tools for reading and running FlightDirector. It sits at the top of the flight list, and in the list view (`Ctrl+Alt+L`) it gets a box to ask it in and its answer in full. `Ctrl+Alt+F11` goes to it from any app.

- **Ask it anything about the board.** What needs you, what each flight did, how a mission is going, which GitHub issues of a repo are open. When it needs a decision from you, it asks with Claude Code's own question picker, its recommendation first.
- **It acts within limits.** It can start launches and missions, type a prompt into a flight that is idle or done, and stop a flight. A start past its limits (a looser permission mode than yours, a whole drive or your home folder, FlightDirector's own data folder, Claude in Chrome, or more than 12 flights running at once), a close, a worktree removal, and a clone wait on an **Assistant asks** card until you allow them. It never answers a permission card or approves a plan.
- **Quick actions.** Saved prompts in one click, grouped by what they do: the board, wrapping up, a repo's GitHub issues, missions, and upkeep. Edit them, or add your own, in Settings, Assistant. **Repeat...** runs one every 10 minutes to once a day: **What's next?** then checks what changed, asks you about every flight that finished or sits idle, and carries out your answers. A repeat only wakes it when something changed, and its turns always run within the limits above.
- **Full is yours to turn on.** **Full** ("act as me", in Settings, Assistant, behind a warning you must tick) lets it answer permission cards, approve plans, land and abandon missions, change settings, and use the mouse and keyboard in FlightDirector's own window, all without asking. It is dangerous: anything it reads, a README, an issue, a flight's output, could steer it. Each time FlightDirector starts, the Assistant runs Limited until you click **Keep Full** on the board, and it can never turn Full on itself. See the [security model](#security-model).
- **Everything it does is logged**, with the prompts it typed, in Settings, Assistant (`assistant-log.jsonl`, see [where data lives](#for-developers)). Turn the Assistant off on the same page.

| | |
| --- | --- |
| ![An Assistant asks card, in the flight list and in the list view: start 1 flight, why it asks (the permission mode acceptEdits lets it do more without asking than your own default), the flight's folder, name, and prompt, what the Assistant says, and Allow and Deny](docs/images/assistant-asks.png) | ![Settings, Assistant: its permission mode and model, Limited and Full, and the warning shown before Full, with a box to tick before Full can be turned on](docs/images/settings-assistant.png) |
| **An Assistant asks card.** What it wants to do, why the app stopped it, and its reason, with Allow and Deny. | **Limited and Full.** Full waits behind a warning you must read and tick. |

![Settings, Assistant, the Assistant log: the start it asked about, then the flight it started once allowed, each with the time, the tool, and what it typed](docs/images/assistant-log.png)

**The Assistant log**: every action, newest first, with what it asked and what it typed.

## What you get

| Feature | What you get |
| --- | --- |
| **Missions** | A Flight Director plans a crew, starts it once you approve, keeps members out of each other's files, brings every permission to you, merges and tests the work, and lands it on your branch. Goal templates, saved missions, and per-repo starting values make the next one a click or two. |
| **Launches** | Start flights in several folders at once, or a saved launch, with an optional first prompt, permission mode, model, and extra folders. **Recent** lists the last 10 folders, each one click to start again. A flight can run in its own git worktree on its own branch, and the **Issue** picker on a row starts it on an open GitHub issue (its first prompt, and the branch `issue-<number>`). |
| **Assistant** | One more Claude Code session that reads the whole board, answers what needs you, and starts, prompts, and stops flights within limits, asking you on a card for anything past them. Quick actions, one of which can repeat every few minutes. **Full** lets it act as you, and is off until you turn it on. |
| **Phone access** | Usable but unstable. The board, terminals, permission cards, and the Assistant from a phone paired over your own Tailscale network. Off by default. |
| **Board** | Live status for every flight: starting, working, needs you, done, idle, exited, error. A compact list view for scanning many at once, which can also send one prompt to several flights, now or, for one still working, when its turn ends. A flight stopped by the usage limit can be set to continue when the limit resets. Flights working in one folder are warned when two of them edit the same file. |
| **Houston** | A Windows toast, taskbar badge, and tray dot when a flight needs you, a plan is ready, or a mission lands or stalls, and one reminder before a permission card you missed closes. |
| **Layouts** | 1, 2, 4, or 8 tiles, or your own saved layouts, with pop-out windows, find in scrollback, and a font size for tiles, diffs, and the editor. |
| **Side panel** | **Files**: a tree with git colors, **Go to file**, **Find in files**, and a simple editor. **Git**: read-only branch, changes, diffs (side by side or inline, optionally hiding unchanged lines), commits, and pull request checks. |
| **Close vs Quit** | Closing the window keeps every flight running. Quit stops them cleanly and offers to resume each session next time. |
| **Updates** | The installed app checks this repo's GitHub Releases, shows **Update ready**, and updates itself once the installer's size and SHA-512 match the release. |

FlightDirector is not an IDE, and it does not stage, commit, or open pull requests. Claude does that inside each flight. The app is for directing, approving, and reviewing, with a simple editor for quick fixes of your own.

## Quick start

You need Windows 10 or 11, [Claude Code](https://docs.anthropic.com/en/docs/claude-code) signed in with `claude` on your `PATH`, and [Git for Windows](https://git-scm.com/download/win).

1. Download `FlightDirector Setup <version>.exe` from the [latest release](https://github.com/TMHSDigital/FlightDirector/releases/latest).
2. Run it. It installs for your user only (no admin rights) and adds Start menu and desktop shortcuts. The installer is not code-signed, so Windows SmartScreen may warn: choose **More info**, then **Run anyway**.
3. FlightDirector opens. Closing the window keeps your flights running in the tray; quit from the tray menu or with `Ctrl+Shift+Q`.

Then:

- **Your first flight:** click **+ Flight** and pick a folder.
- **Your first mission:** click **Mission** at the top of the sidebar (or press `Ctrl+Shift+M`), pick a repo, write a goal (or click a template), and **Start mission**. Read the plan, then **Approve**.
- **Lost?** Press `F1` for the guide, or rest the pointer on any control for a tooltip.

FlightDirector is free to use as a tool, commercial work included; see [Licence](#licence) for what is not allowed.

<details>
<summary><b>All requirements</b></summary>

- Windows 10 or 11
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) installed, with `claude` on your `PATH`. Sign it in once, in a terminal or with **Sign in to Claude Code** in the app; a quiet line at the foot of the flight list says how long the sign-in is good for.
- [Git for Windows](https://git-scm.com/download/win). Claude Code on Windows needs it already; FlightDirector uses its `git` for the git panel and its `curl` for one hook.
- Optional: the [GitHub CLI](https://cli.github.com/) (`gh`), signed in, for the git panel's pull request section, the Issue picker in Launch, and your repositories in Clone. Updates do not need it.

To run from source you also need:

- Node.js 22.22.2 or later on 22, 24.15 or later on 24, or 26 and up (CI runs `pnpm verify` on 22, 24, and 26). The toolchain (Vite, Vitest, Electron) needs it.
- pnpm 10 (`corepack enable` picks up the pinned version, 10.34.9; on Node 25 and later, which do not ship Corepack, run `npm install -g corepack` first)
- The repo on an **NTFS or ReFS** drive. pnpm workspaces need symlinks and junctions, which exFAT does not support.

</details>

<details>
<summary><b>Run from source, and a desktop shortcut</b></summary>

```powershell
git clone https://github.com/TMHSDigital/FlightDirector.git
cd FlightDirector
.\FlightDirector.cmd
```

Or double-click **`FlightDirector.cmd`** in the repo folder. It installs dependencies from the lockfile (quick when nothing changed, so a pull that changes them needs nothing more), builds (a few seconds), and opens the app. For a desktop icon, right-click the file and choose **Send to > Desktop (create shortcut)**.

</details>

<details>
<summary><b>Build the installer yourself</b></summary>

From a clone, build the installer with `pnpm package`, then run `release\dist\FlightDirector Setup <version>.exe`. It is the same installer the releases carry: it installs for your user only (no admin rights) and adds Start menu and desktop shortcuts. The installed app needs no repo, Node, or pnpm; it still needs Claude Code and Git for Windows. Like the releases' installer, it is not code-signed, so SmartScreen may warn.

</details>

<details>
<summary><b>Update the installed app</b></summary>

The installed app updates itself from this repo's GitHub Releases. It reads them over plain HTTPS from GitHub, with no account, sign-in, or token. It looks at start, every hour, and when you choose **Check now** in Settings, and a newer release shows as **Update ready** at the bottom of the sidebar. **Restart to update** downloads that release's installer into a new private folder in temp, checks its size and SHA-512 against the release's `update.json`, quits (running flights are offered for resume), installs silently, and reopens.

To cut a release: move the notes under **Unreleased** in [`CHANGELOG.md`](CHANGELOG.md) to a heading for the new version and commit that. Then run `pnpm update-app` on `main` with a clean working tree (it refuses any other branch). It runs `pnpm verify`, then `pnpm audit` (it stops on an advisory not yet accepted in `scripts/audit-check.mjs`, or when the audit cannot run, for example offline), bumps the patch version (0.1.1 to 0.1.2), or sets the version you give it (`pnpm update-app 1.0.0` for a minor or major release, which must be higher), commits that as `chore(release): 0.1.2`, and tags it `v0.1.2`. Push with `git push --follow-tags`: the tag starts the **Release** workflow, which builds the installer and `update.json` on GitHub's Windows runner from the tagged commit, attests their build provenance, and creates the GitHub release with that version's changelog section and both files attached, which is what installed apps update from. Anyone can check an installer with `gh attestation verify <file> --repo TMHSDigital/FlightDirector`.

</details>

## Security model

FlightDirector runs agents on your machine, so what it will and will not do is fixed, and short:

- **Local only.** The daemon listens on `127.0.0.1`, with a random token for each run that is never written to disk.
- **No arbitrary commands.** The daemon only starts `claude`, types into existing terminals, and runs fixed `git` and `gh` commands, nearly all read-only. The app opens VS Code, Tailscale, and its own update installer only when you ask.
- **Only you approve.** A plan and every permission are answered by you, in the app. No agent can approve either. The Assistant asks you for what it may not do by itself, with a card. The one exception is yours to make: turn on its **Full** level and it answers permissions and approves plans for you, which is dangerous, because anything it reads could steer it; it is off unless you turn it on behind a warning, it can never turn it on itself, and everything it does is logged.
- **Git writes are few and safe.** Worktrees for launches and missions, a clone you ask for, and for a mission you approved, a fast-forward of your branch and, once it is over, deleting that mission's own branches. Never a push, never a force.
- **Your Claude settings are never touched.** Hooks are passed per flight, and no token is written into any generated file.
- **Your phone, only if you turn it on.** Phone access (usable but unstable) is off by default, works over your own Tailscale network only, and each phone is paired by a code you confirm at the PC and can remove at once.
- **No telemetry.**

<details>
<summary><b>The full security model</b></summary>

- The daemon listens on `127.0.0.1` only. A random token is generated for each run, kept in memory, and required on every HTTP and WebSocket request. Each flight gets its own random hook token instead, which opens only that flight's own hook and MCP endpoints.
- The API cannot run arbitrary commands. The daemon only spawns `claude`, writes keystrokes to existing terminals, and runs fixed read-only `git` and `gh` queries with argument arrays (never shell strings). Its only git writes are `git worktree add` and `git worktree remove` for launches and missions, and, when a Flight Director lands a mission you started and approved, moving your base branch forward fast-forward only (your checkout of it only when it has no uncommitted changes) and deleting that mission's own merged branches (also when you abandon a mission, or its Director fails to start); and `git clone` of an https or ssh URL you gave into a new folder you named (no submodules, no prompts, your credentials left to git). Conflict checks between a mission's members use `git merge-tree --write-tree`, which adds only unreachable objects. Never a push, never a forced ref update (a worktree is removed with `--force` only when you chose to throw its changes away, or its folder is already gone), with branch names checked so they can never be read as options. Only you answer a permission prompt, in the app or the flight's tile; no agent can.
- A mission's board is an MCP server in the daemon that answers only each flight's own token, which Claude Code reads from the flight's environment, so the generated config holds no token. The Director's tools are only for the Director, and none of them can approve a plan or a permission: those are yours, in the app.
- Its only file writes and deletes are: the Files view editor's saves (an existing text file inside the flight's folder, never in `.git`, refused if the file changed since it was read); a clone's new folder, deleted again if that clone fails or you stop it (it did not exist before); a forgotten mission's own log; its own detailed trace (`logs\trace-<run>.jsonl`, only while you have turned detailed logging on, the last five runs kept); and the folder of a mission worktree git has already removed but could not delete (only inside that repo's worktree folder, no longer listed by git, with no `.git` in it).
- Extra `claude` arguments go through an allowlist (`--permission-mode`, `--model`, `--add-dir`, and `--chrome` for Claude in Chrome, when you tick it on a launch). Flags that load config, such as `--settings` or `--mcp-config`, are rejected because they could run commands through hooks.
- Flights do not inherit environment variables from a parent Claude Code session.
- Phone access (off by default) is a second listener, also on `127.0.0.1` only, that Tailscale Serve sends your tailnet's https to. It answers nothing without the header Serve adds for your tailnet (the public internet through Funnel does not get it), does not take the app's token or any flight's, and serves a paired phone only the routes on an explicit list. A phone is paired with a one-time code from a QR and your Allow at the PC, gets its own token (only its hash is kept), and is tied to the tailnet login it paired under. Pairing, removing phones, settings, and the Assistant's level stay at the PC. FlightDirector runs three fixed `tailscale` commands and no other: reading Serve, and turning port 8443 on or off.
- The page has no Node access. Folder pickers, toasts, links out, pop-outs, updates, opening the logs folder or a flight's folder (in Explorer or VS Code, found on PATH or in its install folder, given the folder as its only argument), opening the app's own `LICENSE.md` or `THIRD-PARTY-NOTICES.txt`, hotkey registration, quitting, and telling main you took over from the Assistant go through a small set of messages that Electron main checks, along with the window that sent each one. The preload also gives the page the path of a file dropped on a tile, and nothing else of the file. It opens only `https://github.com` links and the one fixed donation link, and installs an update only from this repo's newest GitHub release, downloaded over https from GitHub's own hosts into a new private folder in temp, after checking the installer's size and SHA-512 against that release's `update.json`. The app's windows get only the browser permissions they use (the clipboard, for copy and paste); camera, microphone, location, notifications, and the rest are refused.
- No telemetry.

</details>

## Everyday use

Status dots: red means a flight is blocked on you (a permission prompt, a question from Claude, or an MCP server asking for input) and raises a toast; green means a run finished and you have not looked at it yet; pulsing blue means working; a hollow ring means idle; grey means starting, and a ring with a slash through it that it has exited; amber means the flight's `claude` process crashed, which raises one toast.

When a flight asks for a permission, a card under **Waiting on you** at the top of the flight list shows the whole command, with tags for what a shell command may do beyond reading in its folder (deletes files, outside its folder, git writes, network), or for an edit the change it would make, with **Allow** and **Deny**, so you can answer every flight in one place. Each answer is for that one call. Claude's own prompt stays in the flight's tile, and answering there works too. With the flight list collapsed, a red count on the rail says how many wait. A mission's flights ask under their mission, where **Allow like this** is offered as well.

### Phone access

Usable but unstable: it works, but it is awkward by touch and has rough edges. With it on, a phone can watch and type into flights, answer permission cards, approve plans, start and stop flights and missions (and change or abandon a mission's plan), save files in a flight's folder with the Files view editor, schedule **Continue at...** and cancel queued prompts, and talk to the Assistant at whatever level it runs, Full included, where it acts as you. Settings, the Assistant's level, and pairing stay at the PC. A paired phone is nearly as powerful as sitting at the PC, so remove a lost phone at once (Settings, Phone).

1. Install [Tailscale](https://tailscale.com/) on the PC and on the phone, signed in to the same tailnet.
2. In **Settings**, **Phone (unstable)**, tick **Turn on phone access**, then **Set up for me**: FlightDirector runs the one `tailscale serve` command that sends your tailnet's https on port 8443 to it (or copy the command and run it yourself).
3. **Pair a phone** shows a QR code. Scan it with the phone's camera, then press **Allow** at the PC after checking the phone's name and tailnet login. The code works once, for five minutes.

It is off by default, never reachable from the public internet, and a paired phone can be removed at once in the same place. The [security model](#security-model) has the rest.

| | |
| --- | --- |
| <img src="docs/images/phone.png" width="300" alt="The phone page at a phone's size: the Assistant's reply and box, and a permission card for credit-notes under Waiting on you with Allow and Deny, above the saved launches and Recent; Flights, Terminal, and Files and Git along the bottom"> | ![Settings, Phone: the usable but unstable note, phone access turned on, Tailscale sending the demo tailnet's address to FlightDirector, and a pairing QR code with Cancel pairing](docs/images/settings-phone.png) |
| **The phone page.** Cards, the Assistant, and every flight, with a terminal one tap away. | **Settings, Phone.** Turn it on, let the app set up Tailscale Serve, and pair. |

### Hotkeys and controls

Every hotkey can be changed under **Settings**, at the bottom of the sidebar. Keys a terminal needs, such as `Ctrl+R`, `Ctrl+W`, and `Ctrl+K`, always go to the focused flight, so a hotkey needs two of Ctrl, Alt, and Shift, or a function key.

<details>
<summary><b>Every key and action</b></summary>

| Keys or action | What it does |
| --- | --- |
| **+ Flight** (the icon between **Launch** and **Mission**) | Start a flight in a folder you pick. |
| **Launch** or `Ctrl+Shift+L` | Pick several folders (or a saved launch), tick the ones to start, add an optional first prompt (or give a flight its own with the **Prompt** button on its row), permission mode, model, and **Extra folders** Claude may use (`--add-dir`), then **Launch**. **Save launch** keeps the set for next time. **Save as launch...** on a flight's row, or for selected flights, opens Launch already filled in with them (not the Assistant, a mission's flights, or the sign-in flight). The board shows the launched flights. **Clone a repo...** clones a repository (an https or ssh URL, or one of your GitHub repos when `gh` is signed in) into a new folder and adds it as a row. Tick **Worktree** on a row to run that flight in its own git worktree: a new branch starts from **From** (HEAD if empty), an existing branch is checked out, and launching again reuses the worktree. On a repo with open GitHub issues, the row's **Issue** picker makes the issue you pick that flight's first prompt and its worktree branch `issue-<number>` (it needs `gh`). |
| A saved launch under **Launch** in the sidebar | Start all of its flights in one click, without opening the Launch dialog. |
| **Mission** (at the top of the sidebar, `Ctrl+Shift+M`, or the switch in the Launch dialog) | Give a **Flight Director** a repo and a goal. It plans a crew of members (one or several, each with a task and the files it owns) and shows you the plan; nothing starts until you click **Approve**. Then it starts each member in its own worktree on its own branch. Members cannot edit each other's files, and every permission they need comes to you as a card in the app. When the crew is done, the Director merges their work, runs the tests, and lands it on your base branch, fast-forward only and never pushed, then cleans up the worktrees and branches. Click the mission's name in the sidebar for its view: plan, crew, permissions, and a log of every step. **Mission history** in the sidebar lists past missions and opens one read-only after its flights are closed, with **Start a mission like this...** to run it again with its goal and options filled in. **Advanced** sets the base branch, permission mode, model, crew size, test command, and lets you write the crew yourself; **Save mission** keeps it for one click. |
| **Remove worktree** on an exited flight | Deletes that flight's worktree folder once you answer Yes on its row, and asks again in a dialog if it has uncommitted changes. The branch is kept. |
| Click or drag a flight in the list | Show it in the active tile, or drop it on any tile or edge: while you drag, every tile is outlined and the one under the pointer shows where the flight would go. With the list sorted by start, drop a flight on another row to move it there (a line shows where), or press `Alt+Up` or `Alt+Down` on its row; the order is remembered. A mission's flights stay together under its heading. Its row says how long it has been in its status ("needs you 12m"), the start of what it asks or of its last message, its worktree's branch, and, as a small icon, whether it is shown in a tile, in a tab, in no tile, or in its own window. |
| The sort, the chips, and the magnifier in the flight list's heading | Sort the list by start or by status (flights that need you first). Click a chip such as "2 need you" to show only those flights, and again to show all. The magnifier or `/` opens a box that filters by name, folder, or branch; Esc closes it. Ended flights gather under **Ended**, which collapses. A row never moves while the pointer is over the list. |
| Right-click a flight in the list | Its menu: every action for that flight, with the ones that end or remove something last. The Menu key, `Shift+F10`, and the button at the row's right edge open the same menu. **Stop** (or **Resume** on an exited flight) is also a button on the row when you point at it. A mission's heading has a menu too: open its view, collapse it, abandon it, or close it once it is over. |
| **Pop out** on a flight in the list | Open it in its own window, for example on another monitor. Close that window to bring it back. |
| **Stop**, **Resume**, **Start again**, **Close** on a flight in the list | Stop ends a running flight (it stays resumable). Resume restarts an exited flight with its conversation, in the same tile. Start again starts an exited flight that had no conversation to resume (for example one that exited at sign-in), with the same folder and options. Close removes an exited flight; **Clear exited** at the foot of the list removes them all. A flight whose run is done or idle has **Stop and close** in its menu (and `Delete`), and **Clear finished** stops and closes every such flight in no mission, after one question and with one Undo. Stop asks on the row itself ("Stop? Yes No"; Esc is No). Close does not ask: a line at the foot of the list offers **Undo** for a few seconds (`Ctrl+Z` in the list too), and the flight is only closed for good once that line goes. |
| **Rename** on a flight in the list | Give it a name for its tab, switcher, pop-out, and toasts, for example to tell apart two flights in one folder. Clear the name to go back to the folder name. |
| **Mute** on a flight in the list | No toast, taskbar badge, tray dot, or tray menu item for it; its tile still turns red. |
| Resume banner after a restart | **Resume** or **Dismiss** each previous flight, or **Resume all** and **Dismiss all**. Nothing restarts without asking. |
| `Ctrl+Alt+1/2/4/8` | Switch to a 1, 2, 4, or 8 tile layout. |
| `Ctrl+Alt+K` | Go to a flight by typing part of its name or folder. Type `>` first for a command: an app action (with its hotkey) or a flight's own, such as "Stop: api". Type `?` first to search every flight's terminal text: pick a line to open that flight with Find on it. |
| `Ctrl+Alt+F12` (from any app) | Jump to the next flight that needs you, then to finished runs you have not seen. |
| `Ctrl+Alt+F11` (from any app) | Go to the Assistant: show its tile, starting it first if it has stopped. |
| `Ctrl+Alt+B` | Show or hide the side panel (Files and Git). |
| `Ctrl+Alt+S` | Collapse the flight list to a narrow rail of status dots (flights that need you first; click a dot to go to that flight), or show it again. Drag the list's right edge to resize it. |
| `Ctrl+Alt+J` | Move focus to the flight list. There, Up and Down move between flights (Home and End to the ends), Enter shows the flight, Left and Right collapse and expand a mission or the Ended group, `F2` renames, `Delete` closes a flight that has ended, and the Menu key opens the flight's menu. Space selects the flight, to act on several together. Tab passes the whole list in one step. |
| `Ctrl+Alt+P` | Move focus to the first permission card waiting on you. On a focused card, `A` allows, `D` opens Deny (Esc goes back to the card), and Up and Down move between cards. The letters act only on the card itself, never from anywhere else. |
| `Ctrl+click`, `Shift+click` on flights in the list | Select several flights (Space and `Shift+Space` do the same by keyboard). A bar at the foot of the list then offers Stop, Stop and close, Close, Mute (or Unmute), Show, Save as launch, and Prompt, each with the count of the selected flights it applies to ("Stop 3"). Stop and Stop and close ask once, Close has one Undo, Save as launch opens Launch filled in with them, and Prompt types one prompt into the selected flights that are idle or done. Esc clears the selection. |
| `Ctrl+Alt+E` | Show the Files view: the flight's folder as a tree. Type part of a path in **Go to file** to open a file without expanding folders. Click a file to open it in a simple editor; `Ctrl+S` saves. If Claude changed the file since you opened it, the save stops and asks: reload it, or overwrite with yours. |
| `Ctrl+Alt+L` | Switch between the tiles and a compact list of every flight. In the list, tick flights, write a prompt above the table, and **Send** (or `Ctrl+Enter`) to type it into each one that is idle or done; the others are skipped and named, unless **Send when it finishes** is ticked, which holds it for a working flight until its turn ends. |
| Select text in a tile, `Ctrl+C` | Copy it. With nothing selected, `Ctrl+C` goes to Claude as usual (it interrupts). Paste text with `Ctrl+V` or `Ctrl+Shift+V`, or right-click (with text selected, right-click copies it), as in Windows Terminal. Paste an image with `Alt+V`, Claude Code's image paste on Windows; `Ctrl+V` with an image and no text on the clipboard also goes to Claude. Drop files from Explorer on a tile to type their paths, quoted when they have spaces. A file path Claude prints, such as `src/app.ts:42`, is a link: a click opens the file in the editor at that line. |
| `Ctrl+Alt+F` | Find in the focused tile's or pop-out's scrollback: Enter for next, Shift+Enter for previous, Esc to close. |
| `Ctrl+Alt+Space` (from any app) | Hide FlightDirector if it is in front, otherwise bring it forward. |
| Window X | Hide to the tray. Flights keep running. |
| `Ctrl+Shift+Q` or tray menu Quit | Stop every flight and exit; asks first if any flight is working or a file you are editing has unsaved changes. |
| **?** at the bottom right of the sidebar, or `F1` | A guide to the whole app: what each status dot means, launches, worktrees, missions, layouts, Files and Git, and your hotkeys. Rest the pointer on any control that is not obvious for a tooltip. |
| **Settings** (bottom of the sidebar) | Pages picked from a list on the left. **Notifications**: a toast for each finished run. **Font size**: for every tile, pop-out, diff, and the editor. **Hotkeys**. **Worktrees**: where launch worktrees go, and the ones still on disk, each with **Remove**, and **Remove clean worktrees** for all those with no uncommitted changes at once. **Missions**: what new missions start with (members at most, permission mode, model), your goal templates, and instructions for every Director. **Assistant**: whether it runs, its permission mode and model, Claude in Chrome for it, Limited or Full, its log, and its quick actions. **Phone (unstable)**: phone access, Tailscale Serve, and paired phones. **Claude Code**: how long its sign-in is good for, and **Sign in to Claude Code**. **Updates**: the version, and updates from GitHub Releases (**Check now**, **Restart to update**). **Logs**: **Open logs folder**, **Copy diagnostics** (a short report for a bug report, with folder paths, names, and tokens removed), **Support page** (opens [`SUPPORT.md`](SUPPORT.md) on GitHub), **Send feedback** (a bug or an idea, opened on GitHub's new-issue page filled in, for you to submit), and **Detailed logging** (a trace of everything the app does, off unless you turn it on, for a bug that is hard to pin down). **About**: what the licence allows, the licence and third-party notices, the changelog, support and security links, and donations. |

</details>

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
| `Notification` (`idle_prompt`, Claude's prompt has waited about a minute) | `done`, if the flight was still working or needed you (a turn you interrupted with Esc sends no `Stop`) |
| `PreToolUse` for `AskUserQuestion` (Claude asks you a question) | `needs-you` (raises Houston) |
| The call that waited runs or fails, or its batch of calls ends | `working`, once no call of the flight still waits on you |
| `Stop` while a background subagent or shell it started still runs | `background`: not done yet, since Claude starts a turn by itself when that work finishes |
| `Stop` with a schedule set (`/loop`, a wakeup, or a cron) | `scheduled`: waiting, and Claude starts its next turn by itself |
| `Stop` | `done` until you look at it, then `idle` |
| **Continue at...** set for a flight the usage limit stopped | `paused` until the continue is typed |
| PTY exits 0 / non-zero | `exited` / `error` |
| **Stop** in the flight list | `exited` (shown as stopped, and resumable) |

## For developers

<details>
<summary><b>Develop</b></summary>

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

The dev app and the installed app share `%APPDATA%\FlightDirector` unless `FD_PROFILE` is set, so without it a dev build exits while the installed app is running (it says so in the console) and the installed window comes forward.

</details>

<details>
<summary><b>Commands</b></summary>

| Command | What it does |
| --- | --- |
| `pnpm dev` | Builds the Node packages, starts the Vite dev server, and launches Electron. |
| `pnpm test` | Runs the Vitest suite. Needs `git`; never needs `claude` or `gh`. |
| `pnpm coverage` | The Vitest suite with v8 coverage: a summary, and an HTML report in `coverage\`. Not part of `pnpm verify`. |
| `pnpm lint` / `pnpm format` | Biome check, or check and fix. |
| `pnpm typecheck` | `tsc --noEmit` in every workspace. |
| `pnpm build` | Compiles every workspace. |
| `pnpm package` | Builds `release\dist\FlightDirector Setup <version>.exe` (NSIS) and `update.json`. Not part of `pnpm verify`. |
| `pnpm update-app [x.y.z]` | Verify, run `pnpm audit` (it stops on an advisory not accepted in `scripts/audit-check.mjs`; see [`CONTRIBUTING.md`](CONTRIBUTING.md)), bump the patch version (or set the higher version given), and commit and tag it. `git push --follow-tags` then starts the Release workflow. |
| `pnpm publish-release` | Create the version's GitHub release from its changelog section, with the installer and `update.json` attached. The Release workflow runs it; by hand only if the workflow cannot. |
| `pnpm icons` | Redraw the app and tray icons into `apps/desktop/assets` (they are drawn in code; the results are committed). |
| `pnpm brand` | Redraw the mark, lockup, README banner, and social card into `docs/brand` (rendered with Electron; needs Windows for the Bahnschrift wordmark). |
| `pnpm verify` | Lint, the privacy check (no real email address or home folder in a tracked file), typecheck, test, and build, stopping at the first failure. Run before every commit. |
| `pnpm site` | Preview the website in `site/` at `http://127.0.0.1:4321`. Keep it in step with this README. |
| `pnpm logs` | Read a detailed-logging trace (Settings, Logs) as a timeline, filtered by flight, area, level, or time. |
| `pnpm demo` | After `pnpm build`: an isolated FlightDirector with demo repos in a temp folder and a stand-in for `claude`. It never touches your own data or a running app. |
| `pnpm demo:drive` | The scripted tour of that demo (a mission, flights, then the Assistant), for recordings. Starts its own instance if none is running. |
| `pnpm demo:shots` | Retake the README screenshots in `docs/images` (the mission's, the flights', the Assistant's, and the phone's) from a fresh demo instance. Look at each before committing. |
| `pnpm demo:media` | Retake the GIFs and the trailer in `docs/images` from one recorded tour (needs ffmpeg). Look at each before committing. |
| `pnpm demo:load` | After `pnpm build`: how many flights at once (`pnpm demo:load 10 50 100`): time to working and done, memory, and the page's long tasks. With the stand-in, so not real sessions' memory. |
| `pnpm e2e` | After `pnpm build`: a smoke test of the real app with the stand-in. Three flights must reach done; two stop for a permission on the way, one allowed and one denied on its card, and each tile must show the answer it got. Not part of `pnpm verify`; CI runs it on every push to `main` and nightly (`e2e.yml`), and the Release workflow runs it before it packages. |

</details>

<details>
<summary><b>Where data lives</b></summary>

Everything FlightDirector keeps is in `%APPDATA%\FlightDirector`:

| File | What it holds |
| --- | --- |
| `layouts.json` | The last board, saved layouts, the side panel's width and view, the flight list's width, sort, dragged order, and whether it is collapsed, and whether diffs show inline and hide unchanged lines. |
| `flights.json` | Flights you can resume: folder, flags, name, color, worktree, and Claude session ID. Rewritten as flights change, so a crash or reboot loses nothing. |
| `settings.json` | Your hotkey changes, the terminal font size, whether a finished run raises a toast, what new missions start with, your goal templates (and the built-in ones you hid), your instructions for every Director, detailed logging, the Assistant's settings (whether it runs, its permission mode and model, Claude in Chrome, the level you last chose, your quick actions, and the last repeat), and, if you chose one, the folder for launch worktrees. |
| `launches.json` | Your saved launches: each flight's name, folder, color, first prompt, options, and worktree branch. |
| `recent.json` | The last 10 folders flights were started in, newest first, for **Recent** in the sidebar. |
| `worktree-repos.json` | The repos FlightDirector made launch worktrees in, so Settings still lists those worktrees after their flights are closed. A repo is dropped once it has none left. |
| `missions.json` | Each mission: its goal, base branch, options, plan, approval, and who owns which file. The newest 100 ended missions are kept. |
| `missions\` | One log per mission (`<mission id>.jsonl`): every step from start to landing and cleanup. Kept after the mission ends. |
| `assistant.json`, `assistant\` | The Assistant's last Claude session, so it keeps its conversation, your answers about idle flights (Leave it, Ask me later), and the folder it runs in. |
| `assistant-log.jsonl` | Everything the Assistant did in the app, with the prompts it typed. Past 4 MiB it starts again, and the one before is kept as `assistant-log.old.jsonl`. It stays on this machine. |
| `window-state.json` | Where the board and the last pop-out were on screen, so they reopen there. |
| `last-update.json` | Written just before an update's installer runs: the version it ran from, the one it installs, and when, so the next start can say in `daemon.log` whether the update took. Removed at that start. |
| `devices.json` | Phone access: whether it is on, the phone listener's port, and each paired phone's name, tailnet login, and a hash of its token (never the token). |
| `hooks\` | One settings file per running flight, holding only its hook URLs, and for a mission's flights and the Assistant one MCP config naming the daemon's MCP server. Neither holds a token. Removed when the flight exits. |
| `logs\` | `daemon.log` (and `daemon.old.log`, about 2 MB in all): the daemon's and the app's own messages and errors, including what an update did. With detailed logging on (Settings, Logs), also `trace-<run>.jsonl` (and `trace-<run>.<n>.jsonl` for each 20 MB after the first): every event, one per line, the last five runs kept and at most 100 MB of each (about 500 MB in all); `pnpm logs` reads it. **Open logs folder** in Settings opens it. They hold folder paths and names, so for a bug report use **Copy diagnostics** beside it. |

A file that fails to load is kept beside it as `<name>.corrupt-<time>.json` instead of being overwritten, and what is still valid in it (settings, launches, layouts, resume offers) is kept. The daemon's token is never written to disk. Claude Code's own sessions and settings stay where Claude Code keeps them.

</details>

<details>
<summary><b>Repo layout</b></summary>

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
  SPEC.md     The spec: v1, Constellation, and the Flight Director
  BRAND.md    The brand: mark, wordmark, Ops Black palette, and how to regenerate them
  brand/      Brand artwork (generated by pnpm brand)
  images/     README screenshots, demo GIFs, and trailer (demo projects; account details removed)
.githooks/    pre-push: gitleaks on the pushed commits, then pnpm verify
CHANGELOG.md         What changed in each release
FlightDirector.cmd   Double-click launcher for running from the repo
```

</details>

<details>
<summary><b>Roadmap</b></summary>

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
| v5 | Phone access | Usable but unstable (1.13.0) | The board, terminals, permission cards, and the Assistant from a paired phone, over your own tailnet. |

</details>

## Support

Questions go to Discussions, and bugs, ideas, and requests to Issues, both in this repository. Support is best effort, with no guaranteed response time. [`SUPPORT.md`](SUPPORT.md) says what to put in a bug report: the version, your Windows build, `claude --version`, the steps, and the report from **Copy diagnostics** in Settings instead of raw logs. The guide in the app and Settings both link to it. Security problems are reported privately, never in an issue: see [`SECURITY.md`](SECURITY.md).

FlightDirector is free and funded by donations. If it saves you time, you can support it through [GitHub Sponsors](https://github.com/sponsors/TMHSDigital) or [Buy Me a Coffee](https://buymeacoffee.com/tmhospitalj).

## Contributing

The project is developed directly on `main` with small conventional commits (`feat:`, `fix:`, `docs:`, and so on). Every commit must pass `pnpm verify`, and the pre-push hook enforces it. User-facing changes get a line under **Unreleased** in [`CHANGELOG.md`](CHANGELOG.md). Read [`CLAUDE.md`](CLAUDE.md) for the architecture rules and conventions, and [`docs/SPEC.md`](docs/SPEC.md) before any non-trivial change. [`CONTRIBUTING.md`](CONTRIBUTING.md) is the short version for outside contributors, and everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Stack

TypeScript (strict, ESM), pnpm workspaces, Electron, electron-builder, React, Vite, Zustand, node-pty, xterm.js, dockview, Monaco, zod, Vitest, Biome.

## Licence

FlightDirector is source-available, not open source: it is under the [PolyForm Strict License 1.0.0](LICENSE.md), with added permissions for use at work and for contributions.

- You may read the code, and build and run FlightDirector unchanged as a tool for any purpose, commercial work included. What you make with it is yours.
- You may not share builds or copies, make a changed version or build on it, incorporate it or any part of it into another product, or offer it to others as a product or service.
- You may change it to send those changes back as a pull request or issue here. [`CONTRIBUTING.md`](CONTRIBUTING.md) says how a contribution is licensed.

The installer carries the licences of the software FlightDirector ships with in `THIRD-PARTY-NOTICES.txt`, in the install folder.
