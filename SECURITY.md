# Security

FlightDirector runs coding agents on your machine, so a security problem in it can matter. Thank you for reporting one privately.

## How to report

Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Only the maintainers see the report.

Do not post the details of a security problem in a public issue, a discussion, or a pull request.

## What to include

- The FlightDirector version (beside **Settings** at the bottom of the sidebar) and your Windows build.
- What an attacker could do, and what they need first (a local account, a malicious repository, a web page, and so on).
- Steps to reproduce, or a proof of concept.
- The diagnostics report if it helps (**Settings**, **Logs**, **Copy diagnostics**). It replaces paths, names, and tokens with placeholders; read it before you send it.

## What is in scope

The rules FlightDirector keeps are in the [security model](docs/SECURITY-MODEL.md) and in [`docs/SPEC.md`](docs/SPEC.md). A way to break one of them is in scope, for example:

- reaching the daemon without its per-run token, or from another machine other than a paired phone;
- device access (Settings, Devices, off by default; reached only through Tailscale Serve): pairing a phone or another PC's browser without the one-time code and your Allow at the PC, using a phone's token with another tailnet login, getting in through Funnel or without Tailscale's login header, or a paired phone reaching a route outside its fixed list (saving settings, the Assistant's level, cloning, pairing phones, and so on);
- getting the daemon to run a command, write a file, or move a git ref it should not;
- a flight or a mission agent approving its own permission, or starting flights outside an approved plan;
- the Assistant doing in Limited what only Full allows, answering one of its own permission cards or one of its "Assistant asks" cards, or changing its own level, its own on/off switch, the hotkeys, detailed logging, or your rules for every flight (in any level);
- a rule of yours (Settings, Rules) making a call allowed that would have asked, a call it matches running without the refusal or the card, or anyone but you answering the card it raised (a chained, piped, or wrapped command that gets past a rule is in scope; what a script or a program does inside, or another spelling of a command, is a known limit, not a vulnerability);
- a click or key from the Assistant's window control that lands on a protected control (its own row, tile, and cards, its own commands and Quit in the command palette, the sign-in flight and the controls that start it, Settings' Assistant, Hotkeys, Rules, Devices, and Updates pages and the detailed logging controls, the Send feedback dialog, the warning before Full);
- the page reaching Node, opening a link that is not an `https://github.com` link or the one fixed donation link, or getting an installer run that did not come from a release of this repository.

Out of scope: what Claude Code itself does inside a flight with the permissions you grant it, and problems that need an attacker who already controls your Windows account.

### The Assistant's Full level

The Assistant is off the "only you approve" rule in one case, by your own choice. In **Full** ("act as me", Settings, Assistant, off by default and behind a warning you must tick) it answers permission cards, approves mission plans, asks a Director to land, abandons missions, closes flights, removes worktrees, changes settings, and uses the mouse and keyboard in FlightDirector's own window for you, without asking (except stopping or closing a flight that waits on you, which asks in every level). That is as dangerous as it sounds: anything the Assistant reads (a README, an issue, a flight's output, a web page) can steer it, and in Full a successful injection acts with your authority in every repo the app reaches. What Full does once you have turned it on is not a vulnerability. These are:

- any way for the Assistant to turn Full on, or to keep it on after you turned it off;
- an action of the Assistant's that is missing from the Assistant log (`assistant-log.jsonl`, shown in Settings, Assistant);
- Full reaching beyond what the app's own controls do (it has no push, no force, and no command of its own).

The level is held by the daemon, starts at Limited every time the app starts, and changes only when you choose it in the app: after a restart with Full on, the board asks you once whether to keep it, so `settings.json` alone never grants Full, whoever wrote it. The daemon also serves settings from memory while it runs, a flight the Assistant starts cannot be pointed at the app's data folder without a card, and the Assistant's own session is refused edits and shell commands that reach that folder. That last guard is not a wall (a shell has many spellings); the others do not depend on it. None of this stops a program that already runs as you from clicking in the app for you. Keep the Assistant's own permission mode at one that asks.

## What to expect

Reports are handled on a best-effort basis. You will hear back when the report has been read, and again when a fix is released. Fixes ship in the next release, with a note in [`CHANGELOG.md`](CHANGELOG.md) once it is safe to describe.

Only the latest release is supported: update to it before you report.
