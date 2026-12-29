<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/brand/banner-dark.png"><img src="docs/brand/banner-light.png" alt="FlightDirector" width="640"></picture></p>

<p align="center">
  <a href="https://github.com/TMHSDigital/FlightDirector/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/TMHSDigital/FlightDirector?style=flat-square&amp;labelColor=2C3138&amp;label=release&amp;color=E9ECEF"></a>
  <a href="https://github.com/TMHSDigital/FlightDirector/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/TMHSDigital/FlightDirector/total?style=flat-square&amp;labelColor=2C3138&amp;label=downloads&amp;color=1B1E22"></a>
  <a href="#install"><img alt="Windows 10 and 11, x64" src="docs/readme/badge-windows.svg"></a>
  <a href="https://docs.anthropic.com/en/docs/claude-code"><img alt="For Claude Code" src="docs/readme/badge-claude-code.svg"></a>
  <a href="LICENSE.md"><img alt="License: PolyForm Strict 1.0.0" src="docs/readme/badge-license.svg"></a>
</p>

<h3 align="center">Every coding session you run, on one board.</h3>

<p align="center">See what each one is doing and jump to the one that needs you. Or write a goal, approve the plan, and a Flight Director runs a crew of sessions until it lands on your branch. A desktop app for Claude Code on Windows 10 and 11 (x64).</p>

<p align="center"><a href="https://github.com/TMHSDigital/FlightDirector/releases/latest"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-download-for-windows-dark.svg"><img alt="Download for Windows" src="docs/readme/button-download-for-windows-light.svg"></picture></a>&nbsp;<a href="https://tmhsdigital.github.io/FlightDirector/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-website-dark.svg"><img alt="Website" src="docs/readme/button-website-light.svg"></picture></a>&nbsp;<a href="CHANGELOG.md"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-changelog-dark.svg"><img alt="Changelog" src="docs/readme/button-changelog-light.svg"></picture></a></p>

<p align="center"><a href="#missions-hand-over-a-goal"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-missions-dark.svg"><img alt="Missions" src="docs/readme/button-missions-light.svg"></picture></a>&nbsp;<a href="#flights-your-own-sessions-side-by-side"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-flights-dark.svg"><img alt="Flights" src="docs/readme/button-flights-light.svg"></picture></a>&nbsp;<a href="#the-assistant-ask-whats-going-on"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-assistant-dark.svg"><img alt="Assistant" src="docs/readme/button-assistant-light.svg"></picture></a>&nbsp;<a href="#install"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-install-dark.svg"><img alt="Install" src="docs/readme/button-install-light.svg"></picture></a>&nbsp;<a href="#build-from-source"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-build-from-source-dark.svg"><img alt="Build from source" src="docs/readme/button-build-from-source-light.svg"></picture></a>&nbsp;<a href="#security-model"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-security-dark.svg"><img alt="Security" src="docs/readme/button-security-light.svg"></picture></a>&nbsp;<a href="docs/GUIDE.md"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-guide-dark.svg"><img alt="Guide" src="docs/readme/button-guide-light.svg"></picture></a></p>

<p align="center"><img src="docs/images/mission.gif" width="860" alt="A mission from start to finish: a goal is typed, the Flight Director proposes a crew of three, the plan is approved, the members work in their own tiles, one permission is allowed on its card, and the work lands on main."></p>

<p align="center"><i>A whole mission in under 40 seconds, with demo projects and a stand-in for Claude so the wait is short. The <a href="docs/images/trailer.mp4">one-minute trailer</a> shows the flights and the Assistant too.</i></p>

## Why

Eight sessions today means eight windows, each costing memory and screen space, and most of your time goes on finding the one that stopped to ask.

- **The board** puts them in one place. Each session is a **flight**: the real `claude` CLI in its own folder, with your slash commands, skills, sign-in, and permission modes.
- **A mission** is for when you would rather not run the sessions yourself. Say what you want done, and a Flight Director plans the work, runs a crew, and lands the result.
- **The Assistant** is one more session that sees everything running. It tells you what needs you, and starts, prompts, and stops flights within limits you set.

## Missions: hand over a goal

![The plan card in the mission view: three members, each with its task and the files it owns, and Approve and Change buttons](docs/images/mission-plan.png)

1. **Say what you want.** Pick a repo and write the goal, or start from one of twelve templates (a full audit, the open issues, a new feature, more tests, the docs, a security review, and more).
2. **Approve the plan.** The Flight Director reads the repo and proposes a crew: each member with its task and the files it owns. Nothing starts until you approve, and only the plan you read is approved.
3. **Answer only what needs you.** Each member works in its own git worktree on its own branch and cannot edit a file another member owns. When one needs a permission, a card in the middle of the board shows you the whole command.
4. **It lands.** The Director merges the crew's work, runs the tests, and moves your branch forward: fast-forward only, never pushed. Then it removes the crew's worktrees and branches, and every step stays in the mission's log.

## Flights: your own sessions side by side

![The board: four flights in tiles. billing-service needs you (red), with a line under Waiting on you at the top of the flight list, and the other three are working. The side panel shows the focused flight's Git view.](docs/images/board.png)

- **You always know who needs you.** A flight that stops to ask turns red and raises a Windows toast. `Ctrl+Alt+F12` jumps to it from any app, and `Ctrl+Alt+F10` takes you back to the flight you were on.
- **Tiles your way.** 1, 2, 4, or 8 tiles, or your own layout. Drag, split, and tab them, or pop one out to another monitor.
- **A day's work in one click.** Saved launches start several flights at once, each with its own folder, prompt, and, if you like, its own worktree and branch. Prompts you send often are a click away as chips.
- **See what each flight costs.** The list view shows each flight's turns, time worked, and tokens, a mission's header adds them up, and the foot of the flight list shows how much of your plan's usage is used, amber from 80% and a toast at 90%.
- **Review without an IDE.** Files with git colors, a simple editor, a Markdown preview, and a picture viewer, and a read-only Git view with diffs, commits, and pull request checks. Flights that edit the same file, in worktrees of one repo too, are told so.
- **Close the window, keep the work.** Flights run on in the tray. Quit stops them cleanly and offers to resume each one next time.

## The Assistant: ask what's going on

![The Assistant in the list view: asked what needs me, it answers with what is on the board, then asks in a window over the board before starting a flight with a looser permission mode, and the flight starts once allowed.](docs/images/assistant.gif)

- **Ask it about the board.** What needs you, what a flight did, how a mission is going, which issues of a repo are open. `Ctrl+Alt+F11` goes to it from any app.
- **It acts within limits.** It starts launches and missions, prompts flights waiting for their next prompt, and stops flights. Anything past its limits (a looser permission mode than yours, more than 12 flights at once, stopping a flight that waits on you, a close, a worktree removal, a clone) waits on a card until you allow it. In Limited it never answers a permission card or approves a plan.
- **Full is yours to turn on.** Off by default, behind a warning you must tick, it lets the Assistant act as you, except that stopping or closing a flight that waits on you still asks. It is dangerous, since anything it reads could steer it, and each run starts Limited again until you keep Full.
- **Reach it from Claude Duet.** Turn on **Reachable from Claude Duet** in Settings, Assistant, and ask it what needs you from Claude Duet, claude.ai, or the Claude app while you are away. It tells you what each waiting flight asks and passes on your answers. Off by default; anyone signed in to your claude.ai account can reach it.
- **Questions get cards too.** When Claude asks a question with options, you answer it on a card in the app or on your phone, as well as in its tile. A question, or something the Assistant needs your OK for, also opens in a window over the board once you stop typing; put it away and answer later from the sidebar.
- **Everything it does is logged**, with the prompts it typed, in Settings, Assistant log.

<details>
<summary><b>More screenshots</b></summary>

| | |
| --- | --- |
| ![Waiting on you, in the middle of the board: the member api wants to run npm install refunds-kit, what it did before, and Allow, Deny, and Allow like this](docs/images/mission-permission.png) | ![The mission view after landing: the goal, the crew with each member's task and the files it owns, and the log, newest first](docs/images/mission-view.png) |
| **Waiting on you.** One card at a time: who wants to run what. Only you can answer. | **The mission view.** The goal, the crew, and a log of every step. |
| ![Files view: the flight's folder as a tree with git colors, and a changed file open in the editor in a tile](docs/images/files.png) | ![Git panel: the worktree flight's branch, changes, and commits, with the diff of a changed file open beside the flight's terminal](docs/images/git.png) |
| **Files.** The flight's folder with git colors, and a simple editor. | **Git.** Branch, changes, and commits, with a read-only diff. |
| ![The same diff shown inline with Hide unchanged on: 27 unchanged lines folded away, leaving the dark theme the flight added](docs/images/diff-inline.png) | ![List view beside the side panel: every flight with its status, the start of its last message, its turns, and its actions](docs/images/list.png) |
| **Inline diff, unchanged lines hidden.** For a narrow tile. | **List view.** Every flight at a glance, most urgent first. |
| ![The ask window over the blurred board: the Assistant asks to start 1 flight, why it asks, the flight's folder, name, and prompt, what the Assistant says, Allow and Deny, and Answer later](docs/images/assistant-asks.png) | ![Settings, Assistant: its permission mode and model, Limited and Full, and the warning shown before Full](docs/images/settings-assistant.png) |
| **The ask window.** What the Assistant wants, why the app stopped it, and its reason, over the board. | **Limited and Full.** Full waits behind a warning you must tick. |
| <img src="docs/images/phone.png" width="300" alt="The phone page: the Assistant's reply and box, and a permission card under Waiting on you with Allow and Deny"> | ![Launch opened from Save as launch: a flight's folder, color, worktree branch, and name ready to save](docs/images/save-launch.png) |
| **Device access.** Usable but unstable, off by default, over your own Tailscale network. | **Save as launch.** Flights already running become a saved launch. |
| ![Settings, Assistant, the Assistant log: a launch it started, with the prompt it typed, and the card it asked first with your answer](docs/images/assistant-log.png) | |
| **The Assistant log.** Everything it did, newest first, with the prompts it typed. | |

![Demo: one flight from Recent, then a saved launch of four where one turns red and is allowed on its card, and the Git view with the diff of a worktree flight's change.](docs/images/demo.gif)

The screenshots use demo projects, with Claude Code's account line removed.

</details>

## Also in the box

- **Launches** with a first prompt, permission mode, model, and extra folders; **Recent** folders; **Continue** a conversation started in a terminal or VS Code; and an **Issue** picker that starts a flight on an open GitHub issue.
- **Houston**: a toast, taskbar badge, and tray dot when a flight needs you, a plan is ready, or a mission lands or stalls.
- **One prompt, many flights** from the list view, now or when each one's turn ends, and **Continue at...** for a flight stopped by the usage limit.
- **Device access** (usable but unstable): the board, cards, and the Assistant from a phone, or another PC's browser, paired over your own Tailscale network. Off by default.
- **Settings search**: type part of a setting's name, or a word like "chrome", and jump to it.
- **Updates** from this repo's GitHub Releases, installed only once the installer's size and SHA-512 match the release.

FlightDirector is not an IDE, and it does not stage, commit, or open pull requests: Claude does that inside each flight. Every key and action is in [the guide](docs/GUIDE.md).

## Install

You need Windows 10 or 11 on x64 (Windows 11 on ARM runs it under emulation, untested), [Claude Code](https://docs.anthropic.com/en/docs/claude-code) signed in with `claude` on your `PATH`, and [Git for Windows](https://git-scm.com/download/win). The [GitHub CLI](https://cli.github.com/) (`gh`), signed in, is optional: it adds pull request checks, the Issue picker, and your repos in Clone.

1. Download `FlightDirector Setup <version>.exe` from the [latest release](https://github.com/TMHSDigital/FlightDirector/releases/latest).
2. Run it. It installs for your user only, with no admin rights. It is not code-signed, so if SmartScreen warns, choose **More info**, then **Run anyway**.
3. Click **Mission**, pick a repo, write a goal, and approve the plan. Or click **+ Flight** and pick a folder. `F1` opens the guide.

Closing the window keeps your flights running in the tray; quit from the tray menu or with `Ctrl+Shift+Q`. The app updates itself from GitHub Releases.

## Build from source

You need Node.js 22.22.2 or later on 22, 24.15 or later on 24, or 26 and up; pnpm 10 (`corepack enable` picks up the pinned version; on Node 25 and later, which do not ship Corepack, run `npm install -g corepack` first); and the repo on an **NTFS or ReFS** drive, since pnpm workspaces need symlinks and junctions.

```powershell
git clone https://github.com/TMHSDigital/FlightDirector.git
cd FlightDirector
.\FlightDirector.cmd     # install, build, and open the app

pnpm install
pnpm hooks:install       # once per clone: pre-push runs gitleaks, then pnpm verify
pnpm dev                 # daemon + UI with hot reload + Electron
pnpm verify              # lint, privacy check, typecheck, test, build: before every commit
```

[`docs/DEVELOPING.md`](docs/DEVELOPING.md) has every command, how it works inside, where data lives, the repo layout, releases, and the roadmap. [`CONTRIBUTING.md`](CONTRIBUTING.md) is the short version for outside contributors, and [`docs/SPEC.md`](docs/SPEC.md) is the spec.

## Security model

FlightDirector runs agents on your machine, so what it will and will not do is fixed, and short:

- **Local only.** It listens on `127.0.0.1`, with a random token for each run that is never written to disk.
- **No arbitrary commands.** It starts only `claude`, types into terminals it owns, and runs fixed `git` and `gh` commands, nearly all read-only.
- **Only you approve.** You answer every plan and permission, in the app, unless you turn on the Assistant's Full level.
- **Never a push.** Its git writes are worktrees, a clone you ask for, and a fast-forward of your branch for a mission you approved.
- **Your Claude settings are never touched**, and no token is written into any file. **No telemetry.**

The [full security model](docs/SECURITY-MODEL.md) has the rest. Report a problem privately, as [`SECURITY.md`](SECURITY.md) says.

## Support and license

Questions go to Discussions, and bugs and ideas to Issues; [`SUPPORT.md`](SUPPORT.md) says what to put in a bug report. Support is best effort. FlightDirector is free and funded by donations, through [GitHub Sponsors](https://github.com/sponsors/TMHSDigital) or [Buy Me a Coffee](https://buymeacoffee.com/tmhospitalj).

<p><a href="https://github.com/sponsors/TMHSDigital"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-github-sponsors-dark.svg"><img alt="GitHub Sponsors" src="docs/readme/button-github-sponsors-light.svg"></picture></a>&nbsp;<a href="https://buymeacoffee.com/tmhospitalj"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/button-buy-me-a-coffee-dark.svg"><img alt="Buy Me a Coffee" src="docs/readme/button-buy-me-a-coffee-light.svg"></picture></a></p>

FlightDirector is source-available, not open source: it is under the [PolyForm Strict License 1.0.0](LICENSE.md), with added permissions for use at work and for contributions.

- You may read the code, and build and run FlightDirector unchanged as a tool for any purpose, commercial work included. What you make with it is yours.
- You may not share builds or copies, make a changed version or build on it, incorporate it or any part of it into another product, or offer it to others as a product or service.
- You may change it to send those changes back as a pull request or issue here. [`CONTRIBUTING.md`](CONTRIBUTING.md) says how a contribution is licensed.

The installer carries the licenses of the software FlightDirector ships with in `THIRD-PARTY-NOTICES.txt`, in the install folder.
