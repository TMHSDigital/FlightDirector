# Using FlightDirector

How to install FlightDirector, start your first flight, and use the rest: launches, missions, the Assistant, settings, and every key and action. The guide in the app (`F1`) covers the same ground, with your own hotkeys.

## Getting started

From the installer to a first flight takes a few minutes.

### What you need

- Windows 10 or 11, x64.
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code), with `claude` on your `PATH`.
- [Git for Windows](https://git-scm.com/download/win). It also brings the `curl` that Claude Code uses to report to FlightDirector.
- Optional: the [GitHub CLI](https://cli.github.com/) (`gh`), signed in. It adds pull request checks, the **Issue** picker, and your own repos in **Clone a repo...**

### Install it

1. Download `FlightDirector Setup <version>.exe` from the [latest release](https://github.com/TMHSDigital/FlightDirector/releases/latest).
2. Run it. It installs for your user only and needs no admin rights. It is not code-signed: if SmartScreen warns you, choose **More info**, then **Run anyway**.
3. FlightDirector opens on an empty board. If a program it needs was not found, the board says which one and what needs it. Install it, then quit FlightDirector and start it again.

The app updates itself from GitHub Releases: **Restart to update** in Settings, Updates installs a new version when there is one.

### Start your first flight

1. Click **+ Flight** and pick a project's folder. A flight is one Claude Code session in that folder, in a tile of its own.
2. If Claude asks whether you trust the folder, answer in the tile.
3. If Claude Code is not signed in, the line at the foot of the sidebar says so. Click it: Claude Code's own sign-in opens in a tile.
4. Type what you want done, as you would in a terminal. It is the real `claude`, with your slash commands, skills, and settings.

To go on with a conversation you had in a terminal or VS Code, click **Continue** on the empty board, or choose **Past conversation...** on the folder's row in **Launch**.

### When it needs you

A flight that stops to ask turns red, with a toast if FlightDirector is not in front. It gets a line under **Waiting on you**, at the top of the flight list. Click it, and its question takes the middle of the board. Answer there or in the tile. `Ctrl+Alt+F12` takes you to the next flight that needs you, from any app. [Status dots and permission cards](#status-dots-and-permission-cards) has the rest.

### Run several

Start more flights the same way, or several at once with **Launch**. **Layout** at the foot of the sidebar shows 1, 2, 4, or 8 tiles, or a list. Two flights in one project can get in each other's way: tick **Worktree** in **Launch** to give one its own copy of the files, on its own branch. [Saved launches](#saved-launches) starts a whole set with one click.

### Close the window, or quit

Closing the window hides FlightDirector in the tray, and your flights go on. **Quit** in the tray menu, or `Ctrl+Shift+Q`, stops every flight. Next time, a banner offers to resume each one with its conversation. Nothing restarts without asking.

## Status dots and permission cards

### Status dots

- **Red**: the flight is blocked on you (a permission prompt, a question from Claude, a menu left open in its tile, or an MCP server asking for input). It raises a toast.
- **Green**: a run finished, and you have not looked at it yet.
- **Pulsing blue**: working.
- **Slowly pulsing blue ring**: its turn ended, but a subagent or shell it started still runs (background).
- **Dashed ring**: it waits on a schedule it set, such as `/loop` (scheduled).
- **Crescent**: idle for long, so its Claude Code ended to free memory (asleep). Opening or prompting it wakes it with its conversation.
- **Amber ring**: it stopped at the usage limit and continues by itself when the limit resets (paused).
- **Hollow ring**: idle.
- **Gray**: starting.
- **Ring with a slash through it**: it has exited.
- **Amber square**: its last turn ended on an error, such as the usage limit or Claude being overloaded, so the work is not finished (stopped). Its row says why; prompt it to go on.
- **Amber**: the flight's `claude` process crashed. It raises one toast.

### Permission cards

When a flight asks for a permission, it gets a line under **Waiting on you** at the top of the flight list. Click the line (or press `Ctrl+Alt+P`) and its card takes the place of the tiles: one at a time, the oldest first, with the rest in a list beside it. The card shows the whole command, with tags for what a shell command may do beyond reading in its folder (deletes or overwrites, publishes, outside its folder, cannot be checked, git writes, network), or for an edit the change it would make, what the flight did before, and **Allow** and **Deny** at the bottom, so you can answer every flight in one place. Each is for that one call. **Allow like this** also allows calls like it from that flight until it ends: the card says exactly how much that covers, and it is missing where a call should always ask (a chained command, anything outside the flight's folder, an agent's call, one of your own rules). The flight's row then says how many answers are remembered; click it to see them and take them back. Claude's own prompt stays in the flight's tile, and answering there works too. With the flight list collapsed, a red count on the rail says how many wait; click it to open them. For a mission's flight, **Allow like this** holds for the whole mission.

After an answer the next card comes up by itself, and the buttons stay in the same place. For a moment it takes no click or key, so a double click never answers two. A card that comes in meanwhile goes to the end of the list. On a card, `A` allows, `D` opens Deny, `1` to `9` pick an answer, and Up and Down go to the card before or after. Esc, or **Back to the tiles**, brings the board back as it was. The view never opens by itself.

### Prompts that run out

In a flight that otherwise asks nothing, Claude Code waits only two minutes for two kinds of permission and then blocks the call: a removal its own safety check stops, such as `rm -rf "$DIR"/*`, and the call after three in a row that auto mode blocked. FlightDirector stops that countdown, so the prompt waits until you answer. **Keep a permission prompt waiting** in Settings, Claude Code sets a limit instead: 30 minutes, 10 minutes, or Claude Code's own two. The card then says how long is left, and an arrow key in the flight's tile keeps it waiting. When the time runs out the call is blocked, the card goes, and **Not run** at the top of the flight list says which flight went on and what it did not run, with a toast. **Go to tile** takes you there to tell it what you want.

### Question cards

When Claude asks a question with options, a **question card** shows there too: pick an option for each question, or **Other** to write your own, then **Answer**. The menu in the flight's tile still works, and the first answer wins. A paired phone shows question cards too.

### The ask window

A flight's question, and anything the Assistant needs your OK for, also opens in a window over the board, one at a time. It waits until you stop typing in a terminal, so no key meant for Claude lands in it. **Answer later** (or Esc) puts it away until something new asks, and it stays under **Waiting on you**, which `Ctrl+Alt+P` opens. Turn it off with **Open a window when a flight or the Assistant asks you something** in Settings, Notifications.

## Saved launches

A launch starts several flights at once. Save it, and the same set starts with one click.

![Launch, opened from Save as launch: a flight's folder, color, worktree branch, and name ready to save](images/save-launch.png "Save as launch, filled in from a flight")

### Make one

1. Click **Launch**, or press `Ctrl+Shift+L`.
2. Add folders with **Add folders...**, from **Recent**, or with **Clone a repo...** Each folder is a row, and each ticked row becomes a flight.
3. Set what they start with: a first prompt, a permission mode, a model, and extra folders Claude may use. All of it is optional.
4. Type a name beside **Save launch** and click it. Or click **Launch** to start the flights without saving.

Flights that already run can become a launch too: choose **Save as launch...** in a flight's menu, or select several flights and use the bar at the foot of the list.

### Start one

Click its name under **Saved launches** in the sidebar. To change one first, open **Launch** and pick it at the top. **Delete** there removes it.

A saved launch always starts new conversations.

### What each row can have

- **A name and a color**, for the flight's tab and toasts.
- **Its own prompt.** The **Prompt** button gives the flight a first prompt of its own, in place of the shared one.
- **An issue.** In a repo with open GitHub issues, **Issue...** makes the one you pick the flight's first prompt and names its worktree branch `issue-<number>`. It needs `gh`, signed in.

### Worktrees

Tick **Worktree** on a row to run the flight in its own git worktree: a second folder of the same repo, on its own branch, so two flights never edit the same files on disk. **Branch** names it and **From** says where a new branch starts. An existing branch is checked out, and launching again uses the worktree that is there.

Worktrees go in a `.flights` folder beside each repo, unless you choose another place in Settings, Worktrees. A new worktree has only what git tracks. In Settings, Repos you can list ignored files to copy into each one, such as `.env`, and a setup step for Claude to run first, such as `pnpm install`.

When a flight has ended, **Remove worktree** deletes the folder and keeps the branch. It asks again if there are uncommitted changes.

## Missions

In a mission you write a goal. A **Flight Director** plans the work, runs a crew of flights, and brings the result back to your branch.

### Start one

1. Click **Mission**, or press `Ctrl+Shift+M`.
2. Choose the repo.
3. Write the goal in plain words, or start from a template, such as **More tests**, **Docs**, or **Security review**.
4. Click **Start mission**.

The Flight Director reads the repo and proposes a crew. You can talk to it in its tile like any other flight.

### Approve the plan

![A mission's plan: three members, each with its task and the files it owns, with Approve and Change](images/mission-plan.png "A plan, waiting for your yes")

The plan lists each member, its task, and the files it owns. **Approve** starts the crew. **Change...** tells the Director what to do differently. No member starts until you approve.

### While it runs

- Each member works in its own worktree, on its own branch.
- A member cannot edit a file that another member owns. The edit is refused, and the member is told to ask the Director.
- When a member needs a permission, its card comes up under the mission. **Allow like this** covers calls like it for the rest of the mission, and the card says which.
- Click the mission's name in the sidebar for its view: the plan, the crew, the permissions, and a log of every step.

### Landing

![The mission view after landing: the goal, the crew with each member's task and files, and the log](images/mission-view.png "The mission, after it landed")

When the crew is done, the Director merges the work, runs the tests, and moves your base branch forward. It only ever fast-forwards, and it never pushes. If your checkout has uncommitted changes, the landing waits. Afterwards the crew's worktrees and branches are removed, and the Director stays so you can ask it about the work.

If the Director ends before landing, the mission offers **Resume the Director** and **Abandon mission...**, which lands nothing.

### Advanced

**Advanced** in the mission form sets the base branch, permission mode, model, the most members at once (6 unless you change it, 12 at most), the test command, and instructions for the Director. **Require a recorded check before landing** makes the Director record what it ran and what it showed. **Write the crew yourself** skips the planning.

**Save mission** keeps it all under **Saved launches**. **Mission history** lists past missions, and **Start a mission like this...** in one opens the form filled in with its goal and options.

## The Assistant

The Assistant is one more Claude Code session, pinned at the top of the flight list. It can see the whole board. It starts with the app, keeps its conversation, and uses no tokens while it waits for you.

### Ask it

Click its row, or press `Ctrl+Alt+F11` from any app, and ask in plain words:

- What needs me?
- What did each flight do today?
- How is the refunds mission going?
- Which issues are open in this repo?
- Start a flight on the login bug.

Its row says what it is doing and for how long. You can write to it while it works: it reads that after the step it is on. **Stop** ends what it is doing and keeps the conversation.

**Quick actions** above its terminal send a saved prompt with one click. **Repeat...** runs one every few minutes, always in Limited. Add your own in Settings, Quick actions.

### Tell it once

**Your notes for the Assistant** in Settings, Assistant holds what you would otherwise tell it again and again, in up to 2,000 characters:

- "acme" means D:\work\acme-api.
- Always suggest plan mode first.
- Keep summaries to three lines.

It reads them when it starts, also when it goes on with its last conversation. Press **Restart the Assistant**, at the top of the page while a change waits, to use it now. Notes are wishes: one that says "never ask me" changes nothing about what it may do.

### Talk to it

Turn on **Talk to the Assistant** in Settings, Assistant, and press **Restart the Assistant** at the top of the page. Then, in the Assistant's tile:

1. Tap **Space** in the empty box and speak. The words appear as you say them.
2. Tap **Space** again to send. One or two words stay in the box: press **Enter** to send them.
3. **Esc** drops what you said. To fix a word, type in the box, then press **Enter**.

This is Claude Code's own dictation. Your voice is sent to Anthropic to be turned into text, and it needs Claude Code signed in with a claude.ai account. Nothing listens before you tap Space, and your other flights and your own Claude Code settings stay as they are. It works at the PC, not from a phone. If it does not hear you, look in Windows Settings: **Privacy & security**, **Microphone**, where desktop apps must be allowed, and **System**, **Sound**, for the input it uses.

### Limited

![The ask window over the board: the Assistant asks to start one flight and why, with Allow, Deny, and Answer later](images/assistant-asks.png "The Assistant asks before it starts a flight")

It starts in Limited. By itself it can start launches and missions, type a prompt into a flight that waits for its next one, and stop flights. It asks you first, on a card, for:

- a start with a looser permission mode than yours, or with Claude in Chrome
- a start in a whole drive, your home folder, or FlightDirector's own data
- a start when 12 flights already run
- stopping a flight that waits on you
- closing a flight, removing a worktree, or cloning a repo

In Limited it never answers a permission card, approves a plan, lands a mission, or changes a setting.

### Full

![Settings, Assistant: its permission mode and model, Limited and Full, and the warning shown before Full](images/settings-assistant.png "Settings, Assistant, with the warning before Full")

**Full: let the Assistant act as me** in Settings, Assistant lets it do those things too, without asking. Stopping or closing a flight that waits on you still asks. Full is off until you tick a warning and turn it on.

It is dangerous. Anything the Assistant reads, such as an issue, a README, or a flight's output, could steer it into allowing or deleting something you would not. Each time FlightDirector starts, it is back in Limited until you choose **Keep Full**.

### Keep it away from some flights

**Hands off** in a flight's menu, or a folder under **Hands off** in Settings, Assistant, keeps flights to yourself. The Assistant can read them but not act on them, in Full too.

### See what it did, or turn it off

**Assistant log** in Settings lists everything it did, with the prompts it typed. Untick **Run the Assistant** in Settings, Assistant to stop it and remove its row.

To reach it while you are away, see [Remote Control](#remote-control-the-assistant-from-claude-duet).

## Remote Control: the Assistant from Claude Duet

Turn on **Reachable from Claude Duet** in Settings, Assistant, then press **Restart the Assistant** at the top of the page. Its Claude Code session then runs with Remote Control, so you can reach it from Claude Duet, claude.ai, or the Claude app while you are away from the PC. Its row shows **Remote**.

- **Ask it what needs you.** It tells you what each waiting flight asks, in the flight's own words, and passes on what you answer: your picks for a question menu, or your reply to a flight whose turn ended on a question. It passes on only your words, and only for a flight whose question it showed you.
- **Its level is yours.** A message you send that way runs at the level you set in the app, Full included. A turn the repeating quick action started stays at Limited until you write to it in the app, a tile, or a paired phone.
- **The name.** It shows as FlightDirector Assistant with this computer's name, unless you set your own in **Session name**.
- **Also every flight** starts every other flight with Remote Control too, named with "(FlightDirector: answer only when the Assistant asks)". Duet can then type into any of them; the name asks it not to, but nothing in the app can stop it.
- **Who can reach it.** Anyone signed in to your claude.ai account. Messages pass through Anthropic's servers. It needs Claude Code signed in with a claude.ai plan (Pro, Max, Team, or Enterprise); with an API key it does not connect.
- **What is logged.** Each start with Remote Control, each message from outside the app (its length), and each answer it passed on (in full) are in Settings, Assistant, the Assistant log, and in daemon.log.

## Device access

For a phone, or another PC's browser. Usable but unstable: it works, but it is awkward by touch and has rough edges.

### What a paired device can do

With it on, a paired device can watch and type into flights, answer permission cards, approve plans, start and stop flights and missions (and change or abandon a mission's plan), save files in a flight's folder with the Files view editor, schedule **Continue at...** and cancel queued prompts, and talk to the Assistant at whatever level it runs, Full included, where it acts as you. Settings, the Assistant's level, and pairing stay at the PC. A paired phone is nearly as powerful as sitting at the PC, so remove a lost phone at once (Settings, Devices).

### Set it up

1. Install [Tailscale](https://tailscale.com/) on the PC and on the phone or other PC, signed in to the same tailnet.
2. In **Settings**, **Devices**, tick **Turn on device access**, then **Set up for me**: FlightDirector runs the one `tailscale serve` command that sends your tailnet's https on port 8443 to it (or copy the command and run it yourself).
3. **Pair a device** shows a QR code. Scan it with the phone's camera, then press **Allow** at the PC after checking the tailnet login and the device's name. The code works once, for five minutes.
4. On another PC there is no camera to scan with: with Tailscale on, open the address shown under the QR code in its browser and type the code shown there, then press **Allow** at the first PC. In a wide window the flight list stays beside the terminal, and beside Files and Git. Do not pair a PC that other people use.

| | |
| --- | --- |
| <img src="images/phone.png" width="300" alt="The phone page at a phone's size: the Assistant's reply and box, and a permission card for credit-notes under Waiting on you with Allow and Deny, above the saved launches and Recent; Flights, Terminal, and Files and Git along the bottom"> | ![Settings, Devices: the usable but unstable note, device access turned on, Tailscale sending the demo tailnet's address to FlightDirector, and a pairing QR code with, for another PC, the address and code to type](images/settings-phone.png) |
| **The phone page.** Cards, the Assistant, and every flight, with a terminal one tap away. | **Settings, Devices.** Turn it on, let the app set up Tailscale Serve, and pair. |

### Two PCs

With FlightDirector on two PCs, each board shows its own flights. Pair each PC's browser with the other to reach both; **Reachable from Claude Duet** (Settings, Assistant) reaches either PC's Assistant without Tailscale; and **Move to another computer...** takes the work itself along.

### Is it safe

It is off by default, never reachable from the public internet, and a paired phone can be removed at once in the same place. The [security model](SECURITY-MODEL.md) has the rest.

## Connected apps

For another app on this PC that shows your flights, such as a personal assistant. It is off by default.

### Connect an app

1. In **Settings**, **Connected apps**, tick **Let connected apps look in**, then **Connect an app**.
2. In the other app, choose to connect to FlightDirector. It shows six digits.
3. Type or paste them in FlightDirector and press **Connect** or Enter. You have three tries. FlightDirector then says that the app is connected, and lists it.

If an app you do not know ever shows up there, remove it: a program that already runs as you could connect itself. It could only look, unless you turn on one of the switches below for it.

### Answer cards by voice

If the app can talk with you, tick **Answer cards by voice** next to it. It is off until you do. When a flight then asks for something, the app reads it out and passes on what you say:

- "Yes" allows that one call. "No" denies it, and "no, use the staging server" also tells the flight what to do instead.
- For a question, say the number or the words of an option, or "tell it" and an answer of your own.
- A plan has to be read, so approving it takes a click. A no with what to change works by voice.

FlightDirector writes what is read out. A warning comes first when a call deletes, publishes your work, reaches outside the project, or cannot be checked. Which words the app understands is up to the app. **What apps did** lists what was read out and what was heard, and **Clear** empties it.

### Flights by voice

Tick **Message, start, and stop flights by voice** next to the app to steer flights by talking. It is off until you do. FlightDirector does what you say at once, and the app reads out what was done:

| You say, for example | What happens |
| --- | --- |
| "Tell checkout, also run the tests" | Your words go to that flight. If it is busy, they wait until it is done; its row says so, and you can cancel them from the row's menu. |
| "Start a flight in shop: fix the login page" | A new flight in that project's folder, as **+ Flight** starts one. The project has to be in **Recent**. |
| "Stop checkout" | It stops what it is doing and stays open. |
| "End checkout" | The flight ends. You can resume it. |
| "Never mind", straight after | Your last message is taken back, or the work it began is stopped. A flight you just started ends. |

A flight that waits for your answer gets no message until you have answered it. Missions and the Assistant are not steered this way.

Only apps on this PC can connect, and **Remove** ends one at once. If FlightDirector says two programs connected as your app, and you did not start it twice, remove the app and connect it again.

## Settings

**Settings** is at the bottom of the sidebar. Its pages are in five groups on the left, each with its pages as tabs: **You**, **Flights**, **Assistant**, **Devices and apps**, and **FlightDirector**. To go straight to a setting, type in **Search settings**: part of its name, or a word like "chrome" or "trace". A result opens its page with the setting outlined. The command palette (`Ctrl+Alt+K`, then `>`) finds every page and setting too. Settings opens on the page you had open last.

### Notifications

FlightDirector always raises a toast when a flight needs you while the app is not in front, unless you muted the flight.

- **Toast when a flight finishes while FlightDirector is not in front.** One for each finished run. Off unless you turn it on.
- **Toast when a flight's pull request checks fail.** Once, when running checks end in a failure. It needs the GitHub CLI (`gh`), signed in. Off unless you turn it on.
- **Open a window when a flight or the Assistant asks you something.** On. Untick it to keep questions on their cards in the sidebar only.

### Font size

One size for every tile, pop-out, diff, and the file editor.

- **Draw terminals with the graphics card** (on by default) takes much less of the CPU while flights work. Letters sit a little closer together than without it. A PC without a graphics card for it, or one whose driver just restarted, draws them the way it does with this off.

### Hotkeys

Change any hotkey. The defaults are in [Hotkeys and controls](#hotkeys-and-controls).

### Worktrees

Where launch worktrees go: a `.flights` folder beside each repo, or one folder you choose.

- **Remove clean worktrees.** Below is a list of the worktrees on disk. This removes every one that has no uncommitted changes and no running flight. Their branches stay.

### Prompts

Follow-ups you send often, such as "Run the tests and fix what fails". Each is a chip above the prompt boxes. A click fills it in, and nothing is sent until you send it.

### Missions

What a new mission starts with. You can still change it for each mission.

- **Members at most.** How many members a Flight Director may run at once: 6 unless you change it, and 12 at most.
- **Permission mode.** How much the Director and its members may do without asking.
- **Model.** The model they use. Empty uses your Claude Code default.
- **Instructions for every Director.** Added to each Director's brief.
- **Goal templates.** Your own goals to start from, beside the built-in ones.

### Repos

Defaults for one repo. Launches and missions there start from them.

- **Base branch, Members at most, Permission mode, and Test command.** What a launch or mission in this repo begins with.
- **Worktree folder.** Where this repo's worktrees go, if not where Settings, Worktrees says.
- **Files to copy into new worktrees.** Files that git ignores, such as `.env`, one path a line. They are copied into each new worktree.
- **Setup step for new worktrees.** Such as `pnpm install`. It goes first in the flight's first prompt, so Claude runs it. FlightDirector never does.
- **Start without your MCP servers.** New flights and missions in this repo start none of your own MCP servers, nor those of plugins or your claude.ai connectors, which saves their memory and start time. The flights can't use those tools. A mission's own tools still work. Off unless you turn it on; the Launch dialog has it for one launch.
- **Instructions for this repo's Director.** Added after the ones for every Director.

### Rules

Calls that are never allowed, or that always ask you. They hold in every flight, whatever its permission mode.

- **Add rule.** Match a command from its start, such as `git push`, or a file, such as `.env`. Each part of a chained command is checked, and a command that cannot be read for sure asks you.

What a script does inside is not seen, so a rule stops the ordinary case. It is not a wall.

### Assistant

[The Assistant](#the-assistant) says what each of these means in use.

- **Run the Assistant.** On. Turning it off stops it and takes its row away.
- **Its permission mode and Its model.** For the Assistant's own session, from the next time it starts.
- **Let it use Claude in Chrome.** Its session may use your Chrome through the Claude in Chrome extension, with your sign-ins. Off unless you turn it on.
- **Your notes for the Assistant.** What it should always know or do, such as what you mean by a nickname. Read when it starts.
- **Talk to the Assistant.** Speak to it in its tile with Claude Code's own dictation. Your voice is sent to Anthropic to be turned into text. Off unless you turn it on.
- **Remote Control.** **Reachable from Claude Duet** starts the Assistant so that you can reach it while you are away. **Session name** is what it is called there, and **Also every flight** does the same for each flight. See [Remote Control](#remote-control-the-assistant-from-claude-duet).
- **Hands off.** Folders whose flights the Assistant may read but never act on.
- **What it may do.** **Limited: it asks me first**, or **Full: let the Assistant act as me**.
- **In Full, let it answer cards from a flight's agents.** Off unless you turn it on. Those cards are yours alone otherwise.
- **The Assistant log.** Everything it did in the app.
- **Quick actions.** Your own prompts for it, one click each.

### Devices

Use FlightDirector from a phone or another PC's browser. See [Device access](#device-access).

### Connected apps

Let another app on this PC show your flights. See [Connected apps](#connected-apps).

### Claude Code

- **Sign in to Claude Code.** Runs Claude Code's own sign-in in a tile. FlightDirector never sees a token.
- **Show the plan's usage.** Shows how much of your Claude plan is used at the foot of the flight list. It takes the place of your own status line inside flights.
- **Run what flights start at low priority.** Tests, builds, and scripts that flights start give way to your own programs, on the CPU and on the disk.
- **Put idle flights to sleep.** After an hour without use, an idle flight that no tile shows gives its memory back: Claude Code ends and the flight stays in the list, asleep. Open it, type to it, or prompt it, and it wakes with its conversation in a few seconds. Pick 30 minutes to 8 hours, or **Never**. A flight that works, waits for you, or has something running (a dev server, a background task) never sleeps.
- **Also flights with Remote Control.** Off, since a sleeping flight cannot be reached from claude.ai or the Claude app.
- **Keep a permission prompt waiting.** How long a prompt waits that Claude Code would block after two minutes: until you answer, 30 minutes, 10 minutes, or Claude Code's own two.

### Updates

The version you run. **Check now** looks for a newer one, and **Restart to update** installs it.

### Logs

- **Record a bug.** Logs in detail for a few minutes while you make the problem happen.
- **Copy diagnostics.** Puts a short report for a bug on the clipboard, with folder paths, names, and tokens removed.
- **Send feedback.** Write a bug report or an idea, then open it on GitHub to submit it.
- **Detailed logging.** A step-by-step record of what the app does, kept on this PC. Off unless you turn it on. **Include content** also writes what you type and what terminals show, so turn it off again before you share a log. **Delete traces** removes the record.
- **Activity record.** What each flight ran and edited, with secrets taken out. It goes when you close the flight.
- **Read the logs.** Shows the detailed record and the app's own messages in Settings, with **Daemon errors** listed above.
- **Open logs folder.** Where the app's own messages are kept, in `daemon.log`.

### About

What the license allows, the license and third-party notices, the changelog, and donations. **Help and security** opens the support page and says how to report a security problem privately.

## Hotkeys and controls

Every hotkey can be changed under **Settings**, at the bottom of the sidebar. Keys a terminal needs, such as `Ctrl+R`, `Ctrl+W`, and `Ctrl+K`, always go to the focused flight, so a hotkey needs two of Ctrl, Alt, and Shift, or a function key.

| Keys or action | What it does |
| --- | --- |
| **+ Flight** (the icon between **Launch** and **Mission**) | Start a flight in a folder you pick. |
| **Launch** or `Ctrl+Shift+L` | Pick several folders (or a saved launch), tick the ones to start, add an optional first prompt (or give a flight its own with the **Prompt** button on its row), permission mode, model, and **Extra folders** Claude may use (`--add-dir`), then **Launch**. **Save launch** keeps the set for next time. **Save as launch...** on a flight's row, or for selected flights, opens Launch already filled in with them (not the Assistant, a mission's flights, or the sign-in flight). The board shows the launched flights. **Clone a repo...** clones a repository (an https or ssh URL, or one of your GitHub repos when `gh` is signed in) into a new folder and adds it as a row. Tick **Worktree** on a row to run that flight in its own git worktree: a new branch starts from **From** (HEAD if empty), an existing branch is checked out, and launching again reuses the worktree. On a repo with open GitHub issues, the row's **Issue** picker makes the issue you pick that flight's first prompt and its worktree branch `issue-<number>` (it needs `gh`). |
| A saved launch under **Launch** in the sidebar | Start all of its flights in one click, without opening the Launch dialog. |
| **Mission** (at the top of the sidebar, `Ctrl+Shift+M`, or the switch in the Launch dialog) | Give a **Flight Director** a repo and a goal. It plans a crew of members (one or several, each with a task and the files it owns) and shows you the plan; nothing starts until you click **Approve**. Then it starts each member in its own worktree on its own branch. Members cannot edit each other's files, and every permission they need comes to you as a card in the app. When the crew is done, the Director merges their work, runs the tests, and lands it on your base branch, fast-forward only and never pushed, then cleans up the worktrees and branches. Click the mission's name in the sidebar for its view: plan, crew, permissions, and a log of every step. **Mission history** in the sidebar lists past missions and opens one read-only after its flights are closed, with **Start a mission like this...** to run it again with its goal and options filled in. Each past mission shows its repo and how it ended; the magnifier filters them, and **Remove from history...** in a past mission's view forgets it and deletes its log after you confirm. **Advanced** sets the base branch, permission mode, model, crew size, test command, and lets you write the crew yourself; **Save mission** keeps it for one click. |
| **Remove worktree** on an exited flight | Deletes that flight's worktree folder once you answer Yes on its row, and asks again in a dialog if it has uncommitted changes. The branch is kept. |
| Click or drag a flight in the list | Show it in the active tile, or drop it on any tile or edge: while you drag, every tile is outlined and the one under the pointer shows where the flight would go. With the list sorted by start, drop a flight on another row to move it there (a line shows where), or press `Alt+Up` or `Alt+Down` on its row; the order is remembered. A mission's flights stay together under its heading. Its row says how long it has been in its status ("needs you 12m"), the start of what it asks or of its last message, its worktree's branch, and, as a small icon, whether it is shown in a tile, in a tab, in no tile, or in its own window. |
| The sort, the chips, and the magnifier in the flight list's heading | Sort the list by start or by status (flights that need you first, then crashed or stopped ones, then finished ones). Each chip is a status dot and how many flights have it; hover for its name, click it to show only those flights, and again to show all. The magnifier or `/` opens a box that filters by name, folder, or branch; Esc closes it. Ended flights gather under **Ended**, which collapses. A row never moves while the pointer is over the list. |
| Right-click a flight in the list | Its menu: every action for that flight, with the ones that end or remove something last. The Menu key, `Shift+F10`, and the button at the row's right edge open the same menu. **Stop** (or **Resume** on an exited flight) is also a button on the row when you point at it. A mission's heading has a menu too: open its view, collapse it, abandon it, or close it once it is over. |
| **Pop out** on a flight in the list | Open it in its own window, for example on another monitor. Close that window to bring it back. |
| **Stop**, **Resume**, **Start again**, **Close** on a flight in the list | Stop ends a running flight (it stays resumable). Resume restarts an exited flight with its conversation, in the same tile. Start again starts an exited flight that had no conversation to resume (for example one that exited at sign-in), with the same folder and options. Close removes an exited flight; **Clear exited** at the foot of the list removes them all. A flight whose run is done or idle has **Stop and close** in its menu (and `Delete`), and **Clear finished** stops and closes every such flight in no mission, after one question and with one Undo. Stop asks on the row itself ("Stop? Yes No"; Esc is No). Close does not ask: a line at the foot of the list offers **Undo** for a few seconds (`Ctrl+Z` in the list too), and the flight is only closed for good once that line goes. |
| **Sleep**, **Wake** on a flight in the list | Sleep frees an idle flight's memory now and keeps the flight; idle flights also do it by themselves (**Settings, Claude Code**). Wake, or just opening or prompting it, brings it back with its conversation. If that fails, its row says why, keeps your prompt, and offers **Start again**. |
| **Hand off to a new flight...** in a flight's menu | Start a fresh session on the same work, in the same folder (the flight is stopped first) or a new worktree, with a first prompt made of its branch, commits, changes, and last message. You can edit the prompt first. |
| **Move to another computer...** in a flight's menu | Pack the work that is only on this PC into one zip: commits that are not pushed, stashes, uncommitted changes, untracked files, the ignored files you tick (such as notes), and a handoff text you can edit. The flight is stopped first and the project is only read. The dialog names everything that stays behind. The file is not encrypted, so mind who gets it. |
| **Open a moved project...** in the Launch dialog, or on the empty board | On the other PC: pick the zip, read what it holds, and set it up in a new folder, with the commits, stashes (as branches), uncommitted changes, and files as they were. It says what matches, then offers to start a flight with the handoff text. |
| **Back into a project that is already here**, on that same page | On the first PC, when the work comes back: it is added to the project as new branches, and nothing else changes. If the folder is as you left it when you packed it, you can then switch it to the moved work; what its files held is kept as a branch. |
| **Rename** on a flight in the list | Give it a name for its tab, switcher, pop-out, and toasts, for example to tell apart two flights in one folder. Clear the name to go back to the folder name. |
| `#123 checks failing` on a flight | Its branch's pull request and its checks, from GitHub (needs `gh`, signed in). Click it for the checks in the Git view. The list view can show only **PR checks failing** or **No PR yet**, and Settings, Notifications has a toast for checks that fail. |
| **Mute** on a flight in the list | No toast, taskbar badge, tray dot, or tray menu item for it; its tile still turns red. |
| **Also edited by** on a flight's row | Another flight edited the same file: in the same folder, or in another worktree of the same repo, so two flights that rewrite one file find out before they merge. Shown in amber. |
| **CPU 35%** on a flight's row | How much of the PC's processor the flight and everything it started use now (tests, builds, helpers), from 10% on. What its commands start runs at low priority, so your own programs come first; the switch is in **Settings, Claude Code** |
| The usage line at the foot of the flight list | How much of your Claude plan's most used window (5-hour, weekly, or a spend limit) is used and when it resets; hover for every window. Amber from 80%, with a toast at 90%. Shown once a flight has reported it, for claude.ai plans; turn it off with **Show the plan's usage** in Settings, Claude Code. |
| **Activity** at the bottom of the sidebar | What happened across all flights and missions since the app started, newest first, with what is new since you last looked. Click a line to go to that flight or mission. |
| Resume banner after a restart | **Resume** or **Dismiss** each previous flight, or **Resume all** and **Dismiss all**. Nothing restarts without asking. |
| `Ctrl+Alt+1/2/4/8` | Switch to a 1, 2, 4, or 8 tile layout: `Ctrl+Alt+2` shows two tiles, `Ctrl+Alt+4` four, and `Ctrl+Alt+8` eight. |
| `Ctrl+Alt+K` | Go to a flight by typing part of its name or folder. Type `>` first for a command: an app action (with its hotkey) or a flight's own, such as "Stop: api". Type `?` first to search every flight's terminal text: pick a line to open that flight with Find on it. |
| `Ctrl+Alt+F12` (from any app) | Jump to the next flight that needs you, then to crashed or stopped ones, then to finished runs you have not seen. |
| `Ctrl+Alt+F10` | Back to the flight you were on before. Press it again to go back and forth between the two. The switcher also lists the flights you were last on first, after those that need you. |
| `Ctrl+Alt+F11` (from any app) | Go to the Assistant: show its tile, starting it first if it has stopped. |
| `Ctrl+Alt+B` | Show or hide the side panel (Files and Git). |
| `Ctrl+Alt+S` | Collapse the flight list to a narrow rail of status dots (flights that need you first; click a dot to go to that flight), or show it again. Drag the list's right edge to resize it. |
| `Ctrl+Alt+J` | Move focus to the flight list. There, Up and Down move between flights (Home and End to the ends), Enter shows the flight, Left and Right collapse and expand a mission or the Ended group, `F2` renames, `Delete` closes a flight that has ended, and the Menu key opens the flight's menu. Space selects the flight, to act on several together. Tab passes the whole list in one step. |
| `Ctrl+Alt+P` | Show what waits on you, one at a time, in the middle of the board; press it again (or Esc) to go back to the board as it was. On a permission card, `A` allows and `D` opens Deny (Esc goes back to the card); on a question, `1` to `9` pick an answer and Enter sends it; Up and Down go to the card before or after. The keys act only on the card itself, never from anywhere else. |
| `Ctrl+click`, `Shift+click` on flights in the list | Select several flights (Space and `Shift+Space` do the same by keyboard). A bar at the foot of the list then offers Stop, Stop and close, Sleep, Close, Mute (or Unmute), Show, Save as launch, and Prompt, each with the count of the selected flights it applies to ("Stop 3"). Stop and Stop and close ask once, Close has one Undo, Save as launch opens Launch filled in with them, and Prompt types one prompt into the selected flights waiting for their next prompt. Esc clears the selection. |
| `Ctrl+Alt+E` | Show the Files view: the flight's folder as a tree. Type part of a path in **Go to file** to open a file without expanding folders. Click a file to open it in a simple editor; `Ctrl+S` saves. If Claude changed the file since you opened it, the save stops and asks: reload it, or overwrite with yours. A Markdown file can also be read rendered (**Split** or **Preview** on its tab), and a picture opens in a viewer. |
| `Ctrl+Alt+L` | Switch between the tiles and a compact list of every flight. In the list, tick flights, write a prompt above the table, and **Send** (or `Ctrl+Enter`) to type it into each one waiting for its next prompt (idle, done, scheduled, paused, or in background with only shells running); the others are skipped and named, unless **Send when it finishes** is ticked, which holds it for a working flight until its turn ends. Between turns, the **Activity** column says how long its turns took, as in "3 turns, 25 min in all, last 4 min", and how many tokens its replies used (hover for input, output, and the prompt cache). |
| Select text in a tile, `Ctrl+C` | Copy it. With nothing selected, `Ctrl+C` goes to Claude as usual (it interrupts). Paste text with `Ctrl+V` or `Ctrl+Shift+V`, or right-click (with text selected, right-click copies it), as in Windows Terminal. Paste an image with `Alt+V`, Claude Code's image paste on Windows; `Ctrl+V` with an image and no text on the clipboard also goes to Claude. Drop files from Explorer on a tile to type their paths, quoted when they have spaces. A file path Claude prints, such as `src/app.ts:42`, is a link: a click opens the file in the editor at that line. |
| `Ctrl+Alt+F` | Find in the focused tile's or pop-out's scrollback: Enter for next, Shift+Enter for previous, Esc to close. |
| `Ctrl+Alt+Space` (from any app) | Hide FlightDirector if it is in front, otherwise bring it forward. |
| Window X | Hide to the tray. Flights keep running. |
| `Ctrl+Shift+Q` or tray menu Quit | Stop every flight and exit; asks first if any flight is working or a file you are editing has unsaved changes. |
| **?** at the bottom right of the sidebar, or `F1` | A guide to the whole app: what each status dot means, launches, worktrees, missions, layouts, Files and Git, and your hotkeys. Rest the pointer on any control that is not obvious for a tooltip. |
| **Settings** (bottom of the sidebar) | Five groups on the left (**You**, **Flights**, **Assistant**, **Devices and apps**, **FlightDirector**), each with its pages as tabs, and **Search settings** above them: type part of a setting's name, or a word like "chrome" or "trace", and pick a result to open its page with the setting outlined. It opens on the page you had open last. **Notifications**: a toast for each finished run. **Font size**: for every tile, pop-out, diff, and the editor. **Hotkeys**. **Worktrees**: where launch worktrees go, and the ones still on disk, each with **Remove**, and **Remove clean worktrees** for all those with no uncommitted changes at once. **Prompts**: follow-ups you send often, such as "Run the tests and fix what fails". Each is a chip above the list view's prompt box, the box for flights selected in the flight list, and a launch's first prompt: a click fills it in, and nothing is sent until you send it. **Missions**: what new missions start with (members at most, permission mode, model), your goal templates, and instructions for every Director. **Rules**: calls that are never allowed, or that always ask you, in every flight (`git push`, `.env`), whatever its permission mode. **Repos**: each repo's own defaults for launches and missions there (base branch, worktree folder, permission mode, a mission's test command and member cap, gitignored files to copy into new worktrees, a setup step Claude runs first there, and instructions for its Directors). **Assistant**: whether it runs, its permission mode and model, Claude in Chrome for it, and Limited or Full. **Quick actions**: the saved prompts above its terminal, and your own. **Assistant log**: everything it did. **Devices**: device access, Tailscale Serve, and paired phones. **Claude Code**: how long its sign-in is good for, **Sign in to Claude Code**, and **Show the plan's usage**: the foot of the flight list shows how much of your plan's 5-hour and weekly usage is used and when it resets, amber from 80%, with a toast at 90%. It works by giving each flight a status line, in place of your own. **Updates**: the version, and updates from GitHub Releases (**Check now**, **Restart to update**). **Logs**: **Open logs folder**, **Copy diagnostics** (a short report for a bug report, with folder paths, names, and tokens removed), **Support page** (opens [`SUPPORT.md`](../SUPPORT.md) on GitHub), **Send feedback** (a bug or an idea, opened on GitHub's new-issue page filled in, for you to submit), **Detailed logging** (a trace of everything the app does, off unless you turn it on, for a bug that is hard to pin down, with **Delete traces** to remove what it wrote), and **Record a bug** (the same trace for a few minutes while you make the bug happen, then off again). **About**: what the license allows, the license and third-party notices, the changelog, support and security links, and donations. |

## Troubleshooting

### A flight stays on "starting"

FlightDirector learns a flight's status from Claude Code's hooks. If none arrive within 20 seconds, the row says **No status from Claude: hooks are not reaching FlightDirector**.

1. If Claude asks in the tile whether you trust the folder, answer that first.
2. Check that Git for Windows is installed. Its `curl` reports that a session started.
3. Check that hooks are not turned off in your Claude settings (`disableAllHooks`), or limited to managed ones by a policy.

### "claude was not found on PATH"

Flights cannot start without Claude Code. Install it, and check in a new terminal that `claude --version` answers. Then quit FlightDirector from the tray menu and start it again: it reads `PATH` only when it starts.

### The first prompt was not typed

Without `curl`, Claude Code cannot say that a session started, so a launch does not type its first prompt. Choose **Send first prompt** on the flight once Claude is ready. Installing Git for Windows and starting FlightDirector again fixes it.

### "Not signed in", or a flight that stops at once

Click the sign-in line at the foot of the sidebar, or **Sign in to Claude Code** in Settings, Claude Code. Then choose **Resume** or **Start again** on the flight.

### A flight stopped at the usage limit

**Continue at...** in its menu types "continue" into it when the limit resets. An amber ring means that is already set. **Cancel continue** leaves it to you.

### A call was blocked before I answered

Claude Code blocks some calls after two minutes. FlightDirector keeps those prompts waiting, unless **Keep a permission prompt waiting** in Settings, Claude Code is set to a time. **Not run** at the top of the flight list names the flight and the call. Go to its tile and tell it what you want.

### No pull request checks, or no Issue picker

Both need the GitHub CLI. Install [gh](https://cli.github.com/), run `gh auth login`, then quit FlightDirector and start it again.

### A mission does not land

The landing waits while your checkout of the base branch has uncommitted changes. Commit or stash them. If the Director has ended, choose **Resume the Director** in the mission.

### The window is gone, but flights still run

Closing the window hides it in the tray. Click the tray icon, or press `Ctrl+Alt+Space`. To stop everything, choose **Quit** in the tray menu.

### SmartScreen warns about the installer

The installer is not code-signed. Choose **More info**, then **Run anyway**. Download it only from the [releases page](https://github.com/TMHSDigital/FlightDirector/releases).

### Report a bug

1. Use **Record a bug** in Settings, Logs, and make the problem happen.
2. Click **Copy diagnostics for the recording**. Folder paths, names, and tokens are replaced, but read it before you post it.
3. Open an [issue](https://github.com/TMHSDigital/FlightDirector/issues/new/choose) with the steps and that report. Questions go to [Discussions](https://github.com/TMHSDigital/FlightDirector/discussions).

For a security problem, follow [SECURITY.md](../SECURITY.md) instead of opening an issue.
