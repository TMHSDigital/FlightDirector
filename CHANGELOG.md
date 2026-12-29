# Changelog

What changed in each FlightDirector release, newest first. Versions match the installer and the version under **Settings**, and each has a git tag (`v0.1.6` and so on). The design behind all of it is in [`docs/SPEC.md`](docs/SPEC.md).

## Unreleased

- **The Assistant is no longer refused harmless commands.** Its guard keeps it away from FlightDirector's own files, but it also refused any command that named AppData, such as one reading its own temporary files, and any `..`, even in another project. Now it follows where such a command leads, links included, and refuses it only when it reaches FlightDirector's files or cannot be followed for certain. The refusal says which of the two it was (#684, #724).
- The guard also catches a few ways around it that it missed before, such as a `..` further on in a path.

## 1.36.1 (2026-12-29)

Permission prompts really wait for you now, and four small fixes.

- **Permission prompts now really wait for you.** In a flight that otherwise asks nothing, Claude Code gives you two minutes for some permissions, such as a removal its safety check stops, and then blocks the call. FlightDirector was meant to stop that countdown since 1.33.0, but in the installed app it never did: Claude Code draws its prompts slightly differently there, and FlightDirector did not recognize them. Now it does, and it stops the countdown of such a removal even when it cannot read the prompt. The prompt waits until you answer, or for the time you chose in **Settings**, Claude Code (#718).
- **A flight keeps its pull request on its row when git is slow.** On a very busy disk the pull request could vanish for a few minutes, and if its checks failed just then, you were not told (#782).
- **The Assistant is told which prompt a report is about.** Its reports now quote the first words of the prompt, and say whether a prompt that was never sent was cancelled, or the turn it waited for was stopped or failed (#783).
- **The Assistant reads less.** Looking at a flight no longer hands it the project's last 20 commits each time, only the newest three (#785).
- The detailed log has each flight's real process id, where it said 0 (#784).

## 1.36.0 (2026-12-28)

A new look for Settings and for what waits on you, many visual fixes, and much less load on your PC while flights work.

### What you will notice first

- **Settings in five groups.** You, Flights, Assistant, Devices and apps, and FlightDirector, each with its pages as tabs, and a search box that jumps straight to any setting. Settings opens where you left it, and the command palette now finds every setting too. Quick actions and the Assistant log have pages of their own (#769).
- **Waiting on you, one at a time.** What waits on you now opens in the middle of the board: one card with room to read it, what the flight did before, and the others in a list beside it. After an answer the next one comes up, and the buttons never move, so you can go through many without moving the mouse. A double click never answers two. Open it from **Waiting on you** in the flight list or with `Ctrl+Alt+P`; Esc brings the tiles back as they were (#770).
- **One set of sizes for the whole app.** Buttons, text boxes, menus, tick boxes, headings, and the space between them now come from one scale, so things in one row line up and the same kind of button looks the same everywhere (#741, #742, #752, #753, #754, #755, #763, #772).
- **Flights that matter come first, in the same order everywhere.** The list sorted by status, the list view, the switcher, missions, and "next flight" go by: needs you, crashed or stopped, done, working, then the rest (#739).
- **Room for your flights in a low window.** The list always keeps about three flights in sight. What waits on you takes one short line each. What a command may do ("deletes or overwrites") now stands above it (#730, #733).
- **Status chips are a dot and a number,** so they all fit in the flight list. Hover for the name (#749).
- **Start notices come one at a time,** with Previous and Next, and a long list of flights to resume scrolls by itself, so the window never does. On a phone that list is on Flights, the first screen (#736, #747).
- **Settings, Assistant** starts with what it may do. There is one Restart button, at the top, only while a change waits for it (#743).
- **Launch dialog.** Each folder is one line with its path under its name and a small x to remove it, and the title says whether you start flights or a mission (#745, #759, #760).
- **Cancel is beside the main button** at the bottom right of every dialog that does something (#758).
- **Files and Git.** A changed file takes one line. Go to file and Find in files are the same size, and Edit, Split, and Preview are one switch (#746, #766, #767).

### Lighter on your PC

Measured on one PC, before and after. Yours will differ.

- **Terminals are now drawn with the graphics card.** Five working flights on screen took 12% of one processor core, down from 42%. Letters are as sharp as before but sit slightly closer together. If you prefer the old spacing, turn off **Draw terminals with the graphics card** in Settings, Font size; it changes at once. A PC whose graphics card can't do it draws them as before (#774).
- **Low priority covers the disk too.** Builds and tests that flights start now let your own programs read and write first. On a busy hard disk, the slowest reads of another program (one in twenty) took 47 to 67 ms or more, where it was 89 to 130 ms (#773).
- **Browsers and tests that flights start stay at low priority.** Some programs raise their own priority, browsers above all, and so took the CPU from your programs. With **Run what flights start at low priority** on, Windows now keeps them low (#771).
- A flight's CPU, and the check for programs still running before it goes to sleep, now count what its commands start through Git Bash (#771).
- The pulsing dot of a working flight costs less: with five quiet flights at work, the window took 4.9% of a core, down from 8.6% (#778).
- The plan's usage is reported about once a minute for all flights together, not after every message of each one: 5 reports where there were 35 in a test with five flights. What is shown can be up to a minute old (#779).
- Idle flights no longer run git every two minutes to look for their pull request: 12 runs an hour for five flights, down from 447 (#780).

### Added

- **Start flights without your MCP servers.** A choice in the Launch dialog, and in Settings, Repos for every flight in a repo. Claude Code starts all your MCP servers for each flight; without them a flight has a few programs instead of about 20, takes less memory, and can't use their tools. Off unless you turn it on (#777).

### Fixed

- **A flight stopped by the usage limit or an overloaded Claude no longer looks done.** It says "stopped" in amber, in the list, on its tile, and everywhere else (#731).
- A flight's buttons no longer show through the heading of the flight list, and asking "Stop?" no longer hides the flight's name (#732, #751).
- Tab names stay readable beside each other, and terminals in quiet tiles are easier to read (#734, #735).
- The list view no longer needs sideways scrolling: long names and folders are cut, a folder at its start (#737, #738).
- The diff of a new file no longer starts with a deleted line, nor that of a deleted file with an added one (#764).
- Clearing Find in files clears its results (#765).
- Turning on device access no longer says for a moment that its page was not found (#744).
- The keys in Settings, Hotkeys stay in place while you press new ones (#756).
- Smaller fixes: long names on cards and in Activity, the empty board in a small window, hotkeys at the right edge in the command palette, the phone page's "?" button, and wording (#748, #750, #757, #761, #762, #768).

## 1.35.0 (2026-12-27)

### Added

- **Your own notes for the Assistant.** A box in Settings, Assistant holds what it should always know or do, such as "acme means D:\work\acme-api" or "always suggest plan mode first". It reads them each time it starts, also when it goes on with its last conversation. They change nothing about what it may do (#697).
- **Talk to the Assistant.** With the switch on in Settings, Assistant, tap Space in its empty box, speak, and tap Space again to send. The words appear as you speak. It is Claude Code's own dictation, for the Assistant's session only: your voice is sent to Anthropic to be turned into text, and it needs Claude Code signed in with a claude.ai account. Off by default (#698).

## 1.34.2 (2026-12-27)

### Fixed

- **A report reaches the Assistant while a background command of its own still runs.** The note about finished flights used to wait until that command ended, sometimes for hours. It still never breaks into a turn that is working. A note the Assistant did not take is no longer lost: it comes again once it is sure that the first one never will (#726).
- **Much less work in the background when your home folder is a git repo.** FlightDirector took the whole home folder for the Assistant's project and followed every change in it, temporary files and browser caches included. The Assistant's folder no longer counts as part of that repo. A flight you start in your home folder, or at the top of a drive, keeps its live git status, but AppData and Windows' own folders are no longer watched (#727).
- **A prompt taken late is no longer reported as lost.** On a busy PC Claude can be seconds late to start on a prompt. FlightDirector now waits longer, then says "not taken yet", and the Assistant gets a note if the prompt goes in after all, or if another went in instead. It never types a prompt twice (#728).
- **The Assistant's look at a flight no longer waits for a slow git.** After a second it gets everything else, with the last git summary and its age, or a line that says it is missing (#729).

## 1.34.1 (2026-12-27)

### Fixed

- **The board connects again by itself after the PC sleeps.** It stayed disconnected until you clicked **Reconnect**, and meanwhile no toast, tray alert, or card told you that a flight needed you. It now connects again at once when the PC wakes, and keeps trying after any other break. Open dialogs and unsaved edits stay as they are, and a pop-out window comes back too (#720).
- The PC's sleep is no longer logged as a stall of the event loop, or counted as one in Copy diagnostics. The log says how long the PC slept instead (#721).
- A report to the Assistant says how each flight stands when the note is typed. It could say "still working" about a flight that had finished while the note waited. A flight the Assistant has prompted again, stopped, or closed itself is left out (#722).
- After the "still working" note at 30 minutes, the Assistant gets one more note as each of those flights finishes, needs you, or ends (#723).
- The activity record and the Assistant's log keep paths, names from code, and flight ids that were taken for secrets and shown as `<token>`. In a path, only the piece that looks random goes. "Leave it" and "Ask me later" are logged with the flight's name. Copy diagnostics is as strict as before (#725).

## 1.34.0 (2026-12-27)

### Added

- **Idle flights sleep, and wake when you want them.** An idle Claude Code session keeps hundreds of megabytes of memory. After an hour without use, a flight that no tile shows now ends its Claude Code and stays in the list, asleep, with its last message readable in the list view. Open it, type to it, or prompt it (from the board, a phone, the Assistant, or a connected app), and it wakes with its conversation in a few seconds; a prompt goes in once it is ready, once. It wakes with the model, permission mode, and folders you last had in it. If it cannot wake, its row says why and keeps your prompt. A flight that is working, waiting for you, scheduled, in a running mission, or that left something running never sleeps. **Put idle flights to sleep** in **Settings, Claude Code** changes the time or turns it off, and **Sleep** and **Wake** are in a flight's menu (#641).
- **Flights with Remote Control stay awake**, since a sleeping flight cannot be reached from claude.ai or the Claude app. They sleep only if you also turn on **Also flights with Remote Control** in **Settings, Claude Code** (#641).

## 1.33.1 (2026-12-26)

### Fixed

- **FlightDirector no longer freezes for a moment while git starts.** With many busy flights, each start of git could hold up the whole app, for seconds on a busy PC. Git now starts in the background. If the app does stall, `daemon.log` says what held it up, also when that was Windows itself (#568).
- The Assistant says a flight has stopped only once it has. A resume or close right after it no longer fails with "is still running" (#685).
- The detailed log says why a window's connection closed and which kind of API error ended a turn (#686).

## 1.33.0 (2026-12-26)

### Added

- **Permission prompts wait for you.** Claude Code blocks some calls by itself when nobody answers within two minutes: some removals (`rm -rf "$DIR"/*`, for example), and the call after three that auto mode blocked. FlightDirector now stops that countdown, so the prompt and its card stay until you answer. **Keep a permission prompt waiting** in **Settings, Claude Code** sets a limit instead: 30 minutes, 10 minutes, or Claude Code's own two. The card then says how long is left (#718).

## 1.32.1 (2026-12-25)

### Fixed

- Flights reserve much less memory. FlightDirector's own setting for its background service reached every flight, and made each Node program in it (`npx`, MCP helpers, dev servers, test runners) reserve about 220 MB more than in a plain terminal (#717).

## 1.32.0 (2026-12-25)

### Added

- **Steer flights by voice.** An app you connected can now pass on what you tell a flight, start one in a recent project, and stop or end one. It is done at once and the app reads back what was done; "never mind" takes a message or a start back. **Settings, Connected apps** has the switch, one for each app, off until you turn it on. The app must support this too (#716).

### Fixed

- Turning off low priority for what flights start now also puts back a program that had started a moment before. It could stay at low priority until it ended (#714).

## 1.31.0 (2026-12-25)

### Added

- **Flights no longer slow down your PC.** Tests, builds, and scripts that a flight's commands start now run at low priority, so your own programs come first; Claude Code and the terminals stay as quick as before. On by default, with a switch in **Settings, Claude Code** (#714).
- **See which flight uses the CPU.** A flight's row says "CPU 35%" while it and what it started use a good part of the PC's processor (#715).

### Fixed

- **Flights come back after you restart Windows.** When you restarted, shut down, or signed out with flights open, Windows could end them before FlightDirector, which took that for crashes: at the next start there was nothing to resume. They are now offered as after Quit (#713).

## 1.30.0 (2026-12-25)

### Added

- **Answer cards by voice.** An app you connected, such as a personal assistant, can now read out what a flight asks and pass on your spoken yes, no, "no, do it this way", or your pick in a question. **Settings, Connected apps** has the switch, one for each app, off until you turn it on. FlightDirector writes the sentence itself and puts a warning first when a call deletes, publishes, reaches outside the project, or cannot be checked. Approving a plan still needs a click. A list shows what was read out and what was heard. The app must support this too (#712).

### Fixed

- **The tags on a permission card miss much less.** A command inside another one (`bash -c "rm -rf src"`) had no tag, nor had `npm publish`, `gh pr merge`, or `docker system prune`. New are **publishes** and **cannot be checked**, and an edit's card now says when the file is outside the flight's folder. Everyday calls that only look (`kubectl get deploy`, `gh api /repos/...`, a `grep` for a path) are no longer marked (#712).
- **Escape closes Settings again after a switch on the Connected apps page.** The switch lost the keyboard focus while it saved (#712).

## 1.29.0 (2026-12-25)

### Added

- **You are told when a permission ran out of time.** Claude Code waits only two minutes for some removals (`rm -rf "$DIR"/*`, for example) and then goes on without them. **Not run** at the top of the flight list now says which flight that was and what it did not run, with a toast, and the card says beforehand until when Claude Code waits (#705).
- **The Assistant can leave a prompt for a busy flight.** It was refused and had to try again later, up to hours. Now it can hold the prompt until the flight's turn ends, as you can. The row shows it, and **Cancel queued prompt** takes it back (#707).
- **Detailed logs say how the app is doing.** Every 5 minutes, a line on its memory and how busy it was, so a log can show whether it grew or slowed over a day (#709).

### Fixed

- **A flight that waits at "Do you trust this folder?" says so.** It stayed on "starting" with nobody told. Now it needs you, with a toast, and the Assistant knows why it waits (#706).
- **The log no longer keeps a paired device's login.** Older versions wrote it, usually an email address, when a phone or browser was paired. The first start takes it out of the lines still there (#710).
- **Detailed logs hold more.** About half of a detailed log was routine lines about requests between the app's own parts. Each request is now one line, and the routine ones are left out unless they fail or are slow, so a log covers more time before its oldest part goes (#708).
- **Go to file works in a very large folder.** Where listing new files took over 15 seconds it always failed, and file paths in a tile were no links. The files git tracks now show at once, and new ones once they are listed (#683).
- **A permission card goes when Claude Code no longer waits for it.** It stayed for up to a few minutes after, and Allow then did nothing. If Claude Code does not take an Allow, you are told that too (#704).

## 1.28.1 (2026-12-25)

### Fixed

- **+ Flight between Launch and Mission starts a flight again.** After you picked the folder it showed "Converting circular structure to JSON" and started nothing. This was broken since 1.26.0 (#703).

## 1.28.0 (2026-12-24)

### Added

- **See what the Assistant is doing.** Its row and its place in the list view now say the step it is on and for how long, such as "Prompting 3 flights, 8 s", instead of only "working". When it ends early, they say why: you stopped it, a permission was denied, the usage limit was reached, or a card got no answer in time (#693).
- **Write to the Assistant while it works.** Send it a correction or something more from the list view, a quick action, or your phone, and it reads it after the step it is on, in the same conversation (#694).

### Changed

- **Stop ends what the Assistant is doing, not its session.** It is there while the Assistant works, keeps the conversation, and says what was already done. No question is asked first. To end the session, use **End session** in the list view or the command palette (#694).

## 1.27.1 (2026-12-23)

### Fixed

- **Connecting an app takes the digits you type or paste.** FlightDirector could take your own typing for another program's and refuse it ("Another program typed there"). It no longer checks where the six digits come from: type them, paste them (spaces do not matter), or use an on-screen keyboard or remote control, then press **Connect** or Enter. The page says one step at a time, and tells you when the app is connected. What this no longer stops: a program that already runs as you could connect itself. It would get to look, as any connected app does, and nothing more (#691).

## 1.27.0 (2026-12-23)

### Added

- **Move a flight's work to another computer.** **Move to another computer...** in a flight's menu packs everything that is only on this PC into one file: commits you have not pushed, other branches, stashes, uncommitted changes, new files, the ignored files you tick (such as notes), and a handoff text you can edit. You see the whole list first, and what stays behind is named. Files that usually hold a password are never ticked for you. The project is only read, nothing is uploaded, and the flight can still be resumed here, after a question (#687).
- **Open a moved project.** **Open a moved project...** in Launch, or on the empty board, sets that file up on the other PC in a new folder: the commits, branches, stashes (each as a branch), uncommitted changes, and other files as they were. You see everything the file holds before anything is written, it says afterwards what matches, and a flight starts with the handoff text only when you press the button. A damaged or doctored file is refused and leaves nothing behind (#688). Projects whose files have other line endings than their `.gitattributes` asks for work too (#692).
- **Bring moved work back into its project.** When the work returns to the first PC, **Open a moved project...** can also add it to the project that is still there: as new branches, with nothing else changed and a page that shows what differs. If the folder is just as it was when you packed it, you can then switch it to the moved work with one more yes. What its files held is kept as a branch, ignored files are added only where missing, and nothing is merged. Files that can run commands are named first (#690).
- **Pair another PC's browser.** Settings, Phone is now Settings, Devices, and **Pair a device** also shows an address and a code to type, for a PC with no camera. After your **Allow** it can do what a paired phone can. In a wide window the flight list stays beside the terminal. Phones you paired before stay paired.
- **Connect another app on this PC.** Settings, **Connected apps** (off by default) lets an app you pair, such as a personal assistant, connect to FlightDirector. It sees each flight's name, project, status, and what waits for you, and can bring FlightDirector to the front, without opening a flight or taking the keyboard into one. You type six digits it shows, on the keyboard. Only apps on this PC can connect, none can answer a permission or change a setting, and **Remove** ends one at once.
- **Removing a paired device ends it at once.** Until now one that was connected could go on sending to a flight for some seconds after **Remove**. Paired devices are also answered only through FlightDirector's own page, never a page of another site.

## 1.26.0 (2026-12-22)

### Added

- **Continue a conversation you started outside the app.** Pick up a Claude Code conversation from a terminal or VS Code as a flight: **Continue a past conversation...** in the command palette, **Continue** on the empty board, or **Past conversation...** on a row in Launch. Claude Code lists the folder's conversations in the tile and you choose there; FlightDirector does not read them. A launch row can also continue the most recent one directly. After that it is a normal flight, and can be resumed after Quit (#645).
- **Allow like this, for a single flight.** A permission card of a flight in no mission can now also allow calls like it until the flight ends, so the same harmless command does not ask twenty times. The card says exactly how much that covers, above all when it is a whole tool. The flight's row shows how many answers are remembered; click it to see them and take them back. Nothing is saved to a file or to Claude's settings. Some calls always ask: chained commands, anything outside the flight's folder, `.git`, Claude's own files, deleting, questions and plans, calls from a flight's agents or a project's hook, and calls your own rules ask about. Only you can give such an answer, at the PC. One limit to know: FlightDirector reads the command, not what it does. Allowing `npm run` covers every script in that project, including ones added or changed later, by the flight itself too (#609).

### Fixed

- **A prompt is never typed into an open menu.** With a slash command's menu open (`/model`, `/permissions`), a flight showed as done or idle, and a prompt typed by the app was lost in the menu, where its Enter could have chosen an option. The flight now shows that it needs you while a menu is open, and as working while a command such as `/compact` runs. No prompt goes in until Claude's prompt box is back, whoever sends it, and Enter is pressed only once the text shows there. A prompt Claude does not take is reported within about 10 seconds, on the flight's row and to the Assistant, instead of after 30 minutes (#682).
- **Fewer freezes when many folders change at once.** In a repo where a package cache or a clone was being written (a home folder kept in git, for example), FlightDirector started a git process for every folder that changed, hundreds within seconds, and nothing was answered meanwhile: cards, rules, and the board waited for a second or two. It now asks git about them together, one process at a time (#568).
- **A busy disk no longer freezes FlightDirector.** While files changed in a flight's repo on a busy hard disk (a build, a clone), Windows could take seconds to answer FlightDirector's file watching, and cards, rules, and terminals waited with it. The watching now runs in a thread of its own, so only it waits (#568).

## 1.25.0 (2026-12-21)

### Added

- **Activity: what happened while you were away.** **Activity**, at the foot of the sidebar, lists what happened across all flights and missions since the app started, newest first: which finished, needed you, stopped on an error, started, or exited. Filter it, click a line to go to that flight or mission, and see what is new since you last looked. It is on the phone page too (#506).
- **Hand off a flight to a fresh one.** **Hand off to a new flight...** in a flight's menu starts a new Claude Code session on the same work, with a first prompt already written from its branch, commits, uncommitted files, and Claude's last message. Edit it before it is sent, and choose the same folder (the old flight is stopped first, and stays resumable) or a new worktree cut from its last commit (#508).
- **New worktrees start ready to work.** In Settings, Repos, list the gitignored files a repo needs (such as `.env`) and FlightDirector copies them into each worktree it makes for a launch or a mission. Add a setup step (such as `pnpm install`) and Claude runs it first there. The flight's row says while it is setting up, and names any file that was not copied (#639).
- **Rules for every flight.** Settings has a new Rules page: name calls that are never allowed (`rm -rf /`, any change to `.env`) or that always ask you (`git push`), and they hold in every flight, whatever its permission mode. A rule never allows anything, and the Assistant can neither change one nor answer a card one raised. Each part of a chained or piped command is checked (`git add . && git push`), in Bash and PowerShell, and one FlightDirector cannot read for sure asks you (#519).
- **Every flight shows its pull request.** A flight's row and the list view show its branch's pull request and how its checks are doing ("#123 checks failing"), without focusing the flight; click it for the details in the Git view. The list view can show only the flights whose checks fail, or those with no pull request yet, and Settings, Notifications can raise a toast when checks fail (off by default). It needs the GitHub CLI (`gh`), signed in (#643).

## 1.24.0 (2026-12-21)

### Added

- **You can let the Assistant answer cards from a flight's agents.** In Settings, Assistant, under What it may do, **In Full, let it answer cards from a flight's agents** is off by default. With it off, a card one of a flight's agents asked for (often because a project's hook wants a person to confirm a command) is yours alone, in Full too. With it on and Full on, the Assistant answers one when you tell it to, and only a card it listed for you in that turn. Every answer, and every refusal, is in the Assistant log with the agent named (#681).

### Changed

- **A permission card waits as long as its prompt does.** A permission card closed after 10 minutes, though the prompt stayed open in the flight's tile. It now waits for up to a day, as a question card does, and still goes at once when the prompt is answered in the tile, the call goes ahead, or the flight stops. A card one of the flight's agents asked for says so, "Asked by its general-purpose agent", and the Assistant's `list_cards` names the agent (#681).

### Fixed

- **A background agent's permission prompt stays a card until it is answered.** When a flight's background agent asked to run something (for example after a project's hook asked for a person to confirm it), its card went as soon as the main agent finished its turn, while the prompt stayed open in the tile, and the flight showed as running in the background. The card now stays, on the board, in the Assistant's `list_cards`, and in its count of waiting cards, until the call is answered, its agent stops, or the session ends. The flight stays red meanwhile, says which agent is asking ("The general-purpose agent needs your permission to use Bash"), and has nothing typed into it on top of the prompt (#681).

## 1.23.0 (2026-12-20)

### Added

- **The detailed trace follows a question on the board.** At Debug, or while **Record a bug** runs, the trace now says when the ask window was held by another dialog, waited for a pause in typing, opened, was put away, or reopened, and when a question card came and went under **Waiting on you**. `pnpm logs --card <id>` shows a question's whole life, in the daemon and on the board (#680).

### Changed

- **The logs say why an Assistant action failed.** The detailed trace now carries the reason with a failed tool call, not only that it failed, and the Assistant log writes a line with the reason for a call that failed without one, such as typing to a flight that was just closed (#671).
- **A stall in `daemon.log` says more of what it was.** A permission or question waiting on you is no longer named as the work in progress during a stall; the line counts it apart, as requests held waiting on you. The line now also names garbage collection pauses within the stall, the CPU time and page faults of the stall, and any process start or terminal call that held it (#568).
- **More flights in the sidebar.** Saved launches, Recent, and Mission history scrolled in a box of their own above the flights, which scrolled in another. The sidebar's middle is now one scroll area with the flights' heading kept at its top, and Saved launches and Recent start folded while a flight is running (open them with a click; the Launch dialog has both). The divider between the sections and the flights is gone (#666).
- **A mission's name shows whole in the sidebar.** Its heading cut the name first, as "Add refu...", to fit the phase, the count, and **Close mission**. The name now has the room: with a long one, the rest goes to a second line, and **Close mission** is in the heading's **...** menu, with its Undo as before (#668).
- **Refusals read as sentences.** The short messages the app gave when it refused something, such as "not a file: x", "this mission is over", or "no mission with id ...", are now full sentences, such as "x is not a file." and "That mission is no longer there.", in the Files view, the Git view, missions, worktrees, and what the Assistant is told (#655).

### Fixed

- **A flight's question waits for you.** A question card, and the window that shows it, went after about 10 minutes, though the question was still open in the flight's tile, so coming back later left a red flight with nothing to answer but its terminal. A question now waits as a card for as long as its menu is open (up to a day), and the Assistant can still pass on your answer to it. A permission card still closes after 10 minutes. A question card that does time out leaves a line under **Waiting on you** with **Go to tile**, as a permission card does, and the flight's status keeps saying it asks you a question instead of "Claude needs your permission" (#678, #664, #665).
- **Stopping a flight no longer counts as an error when a child had already exited.** taskkill could not end a child process that had exited on its own, and that miss was logged as a daemon error at almost every stop, Quit, and update. It is now an ordinary line; a root or a child still running after taskkill is still an error, and the log keeps taskkill's reason (#662).
- **Dated file names stay readable in the Assistant log and activity records.** A path or file name with a date in it, such as `2026-12-20-pages-redesign.html`, was taken for a secret and written as `<token>`. Paths and slugs are kept now; random tokens are still taken out (#679).
- **Settings no longer shows Full as chosen before you confirm it.** Picking **Full** in Settings, Assistant selected it at once, while its warning was still open and the Assistant was still Limited. Limited now stays selected until you press **Let the Assistant act as me** (#669).
- **Settings and the guide open each page at its top.** Every page scrolled as far as the longest one, so a short page showed a scrollbar over blank space, and a page opened where the last one was left, Hotkeys showing only its last keys. Each page now scrolls only through its own content and opens at its top; the dialog keeps one size (#673).
- **A narrow window keeps the board usable.** The Files and Git panel kept its full width however narrow the window, squeezing the tiles to a few characters a line, cutting off the Assistant panel's buttons, and stacking each list row's buttons. The panel now gives way so the tiles or list keep at least 500 px, the Assistant panel's buttons wrap under its name, a list row's buttons stay on one line, and the window cannot be made smaller than 960 by 600 (#672).
- **No ring around a whole dialog opened from the keyboard.** A dialog opened with a hotkey or the command palette drew a bright focus ring around its whole box. Its controls still show theirs as Tab reaches them (#675).
- **Tall dialogs stay inside the window, with their main button in view.** Launch with the clone form open, or a mission in a short window, ran to the window's bottom edge, and **Launch** or **Start mission** scrolled out of sight. Dialogs now leave as much room below as above, and Launch's and a mission's last row (the name to save as and the button that starts it) stays at the dialog's foot while the rest scrolls (#674).
- **Short labels stay on one line.** Mission history, the FLIGHT DIRECTOR wordmark in a short window, and the Assistant's status in the list view ("done, just now") broke over two or three lines; they now keep to one, the status cut with an ellipsis where there is no room (#677).
- **Narrow tiles keep their controls whole.** In a narrow tile the mission view's **Start a mission like this...** ran past the edge, the diff toolbar broke **Side by side** over two lines, and an empty tile's flight list scrolled sideways. The button now wraps, the toolbar's buttons keep their labels on one line, and a long name in an empty tile ends with an ellipsis. A diff in a tile too narrow for side by side, which is then drawn inline, now shows **Inline** as the view in use, and **Side by side** says why (#676).
- **Small polish.** The usage line keeps its reset time together, so "PM" never starts a line; a permission card breaks a command only at its spaces, never inside a flag such as `--env=local`; the list view's Activity reads "3 turns, 25 min of work, the last 4 min"; the Assistant log shows a line's time alone under a turn of the same day; and a log filter that finds nothing names the filter (#670).
- **The list view gives the table the room.** The Assistant's panel above the list was half the window tall even with a one-line reply, so the table started halfway down. It is now as tall as what it holds, up to half the window, with a long reply scrolling inside; a height you dragged it to still applies (#667).
- **A resumed flight keeps its activity record.** Resuming a flight after an update, Quit, or crash started its record over in a new file and left the old one behind until it was 14 days old. The record now goes on in one file (#663).

## 1.22.0 (2026-12-19)

### Added

- **A window for what flights and the Assistant ask you.** A flight's question, or something the Assistant needs your OK for, opens in a window over the blurred board, one at a time, so it is hard to miss. It waits until you stop typing in a terminal, and never puts the keyboard on a button, so no key meant for Claude answers it. **Answer later** puts it away until something new asks; the cards stay in the sidebar, and `Ctrl+Alt+P` opens it again. On by default; turn it off in Settings, Notifications.

### Changed

- The README, the website, the guide, and the in-app help cover what came in 1.19.0 to 1.21.0: the plan usage line, tokens and turn times, Prompts, Settings search, `Ctrl+Alt+F10`, the Markdown preview and picture viewer, question cards, and "Also edited by" across worktrees. They name the Remote Control switch as Settings shows it, **Reachable from Claude Duet**, and the website's Guide link opens the guide (#656).

### Fixed

- **A permission card no longer moves under the pointer.** The status chips above the flight list wrapped onto more lines as counts changed, moving the cards below them, so a click meant for Allow could land on Deny... They now stay on one line. In the narrow flight list, a card's buttons fill each line, and the reason box for Deny gets a line of its own (#650).
- **Question cards count, and the keyboard reaches them.** The red count on the collapsed flight list now includes flights' questions, and `Ctrl+Alt+P` and Up and Down reach question cards as they do permission cards (#651).
- **The plan usage meter and token counts read right.** Turning off **Show the plan's usage** now hides the meter at once, instead of leaving the last reading up until the next start. A count just under a million says 1M, not 1000k, a mission's token total says it is the Director and crew together, and every usage window, the spend limit too, reads the same way, as in "Spend limit: 40% used, resets 3:00 PM" (#652).
- **The picture viewer and Markdown preview finish what they start.** A file that cannot be drawn as a picture says so instead of loading forever, a picture that cannot be read says "Could not read this picture", the viewer's size button keeps one name (**Actual size**), an empty Markdown file says it is empty, and the in-app help covers both (#653).
- **Settings says what it is doing.** Updates says it is checking until it knows, instead of "Up to date." before the first check. A **Members at most** value outside 1 to the limit says why it was put back. The Assistant's log says it is reading, and a filter that finds nothing says so instead of "Nothing yet.". The Phone page is called Phone, the buttons that add a prompt say whether it is for flights or the Assistant, and the Files view's **Save** keeps `Ctrl+S` in its tooltip (#654).
- **Errors say what happened in plain words.** A file the Files view cannot read or save says why (another program has it open, it is read-only, the disk is full) instead of Node's message with its full path, and an error with no reason of its own says what it means instead of "HTTP 500". A flight that is gone says so without its id. The dialogs when FlightDirector cannot start, or its background service stops, say what it means for your flights and where the log is, without raw log lines (#655).
- **Colors follow the palette everywhere.** The phone's red count, the Assistant's amber labels, and a few other spots used colors of their own that only nearly matched the app's palette; they now use it, and the phone's count reads dark on red like the board's (#657).
- **Stopping a flight is no longer an error.** Each flight stopped or closed on Windows added one to the error count beside the version and to Settings, Logs, though nothing had gone wrong. Only a stop that fails counts now (#660).

## 1.21.0 (2026-12-17)

### Added

- **Reach the Assistant from Claude Duet.** Turn on **Reachable from Claude Duet** in Settings, Assistant, and the Assistant's session starts with Claude Code's Remote Control, so you can ask it what needs you from Claude Duet, claude.ai, or the Claude app while you are away. It tells you what each waiting flight asks and passes on your answers, only your words and only for a flight whose question it showed you. Off by default. Anyone signed in to your claude.ai account can reach it, and a message sent that way runs at the level you set. You can name the session, restart the Assistant from Settings so a change applies now, and, if you want, start every flight with Remote Control too, named so Duet answers it only when the Assistant asks. A **Remote** mark shows on each such row and tab, and every start, message from outside, and answer passed on is logged (#637).
- **Question cards.** When Claude asks a question with options, it shows as a card under **Waiting on you**, in the app and on a paired phone: pick an option for each question, or write your own, and **Answer**. The menu in the flight's tile still works, and the first answer wins (#637).
- **Back to the flight you were on.** `Ctrl+Alt+F10` goes back to the flight you were on before, and pressed again it returns, like Alt+Tab. With nothing typed, the switcher lists the flights you were last on right after those that need you (#606).
- **Reusable prompts for flights.** Keep the follow-ups you send again and again in Settings, Prompts. Each shows as a chip above the list view's prompt box, the box for selected flights, and a launch's first prompt: a click fills it in, after anything already typed, and nothing is sent until you send it (#607).
- **Search settings.** A box above Settings' pages finds a setting by its name or a word for it, such as "chrome" or "trace", and opens its page with the setting outlined (#526).
- **Markdown preview and pictures in the Files view.** A Markdown file's tab can show it rendered, beside the text or alone, with unsaved edits included. Links open other files of the flight, or GitHub pages, and pictures in the flight's folder show; nothing in the file runs, and nothing is loaded from the web. Picture files open in a viewer, fit to the tab or at their own size (#644).
- **How long each flight has worked.** Between turns, the list view's Activity column says how long a flight's turns took in all and the last one, as in "3 turns, 25 min in all, last 4 min". The Assistant sees the same (#507).
- **See your plan's usage before you hit the limit.** The foot of the flight list shows how much of your Claude plan's 5-hour and weekly usage is used and when it resets, amber from 80%, with a toast at 90%. The Launch dialog and a mission's plan say so too, and so does the Assistant. Each flight gets a status line that reports it (in place of your own status line inside flights); turn it off in Settings, Claude Code. Claude Code reports this for claude.ai plans only (#640).
- **Tokens per flight and per mission.** The list view says how many tokens each flight's replies have used since it started, with input, output, and the prompt cache in its tooltip, and a mission's header adds up its Director and crew. FlightDirector reads only the numbers from each flight's Claude Code transcript, never its text (#611).

### Changed

- **Worktree flights of one repo warn about shared files.** "Also edited by" now also compares flights in different worktrees of one repo, and a flight in the repo's main folder, so two issue flights that rewrite the same file find out before they merge (#440).
- **A flight in the background that asked you something says so.** When its turn ends on a question while background work still runs, its row says "Asked you something", quietly, not in red, and the Assistant names it among the flights waiting on you (#571).

### Fixed

- **The daemon no longer waits on its own log.** Every log line the daemon wrote waited until the app had read it, so while the app was busy no hook was answered for seconds at a time. Log lines now go out without holding the daemon up, and a stall line in daemon.log also says how much terminal output came in and how long it waited to be read (#568).
- **Keys typed while the board is disconnected say they were not sent.** They were dropped without a word, so a flight could look hung. The tile now says they were not sent, until keys reach the flight again. Nothing typed meanwhile is sent later (#572).
- **Worktrees in one repo are made one at a time.** Two missions started together, or a Flight Director starting two members at once, ran git's worktree add side by side, and one could fail. The second now waits for the first (#649).

## 1.20.0 (2026-12-16)

### Added

- **Delete traces.** Settings, Logs has a button that deletes every detailed trace in the logs folder, the current one too, such as one written with Include content before you share your PC or a log. daemon.log stays (#622).

### Changed

- **Every window starts a little faster.** The Launch, Settings, and Help dialogs load the first time they open, so pop-outs and the phone page no longer load them at all (#635).

### Fixed

- **Going back to an older version keeps a copy of your data.** An older version drops settings and mission details it does not know when it saves. From this version on, starting a version older than the one that last used your data first copies the data into a `newer-<version>` folder beside it, and Settings, Logs says so (#621).
- **Quit during a clone removes its folder.** Quit stopped a running clone but often exited before git let go of the new folder, so the folder stayed and a second clone to that name failed until you deleted it. Quit now waits a few seconds longer while a clone runs (#617).
- **The installed app ignores FD_DEV_CWD.** Started from a shell where `pnpm dev` had set it, the installed app started a flight in each of its folders, and again on every reload. `FlightDirector.cmd` clears it too, `pnpm logs` reads a dev profile's logs only for a name the app would take and says which folder it read, and the variables the daemon and `pnpm dev` use are documented (#634).

## 1.19.0 (2026-12-15)

### Changed

- **daemon.log says more about a stall.** A line about the daemon stalling now says what the daemon spent that time on (terminal output, terminal snapshots, messages from a window, work set off by a flight's change or hook), and how many stalls were left out since the last line (#568).

### Fixed

- **A mission whose repo was deleted or moved can be removed from history.** Its cleanup could never finish, so Remove from history kept refusing it. Now cleanup stops, says so in the mission's log, and the mission can be removed. A repo on a drive that is not plugged in is tried again instead.
- **A repo's defaults survive a setting from a newer version.** One unknown field in a repo's saved defaults no longer drops that repo's defaults, its worktree folder among them, after going back to an older version (#621).
- **Old traces go, and the Assistant log keeps no secrets.** A detailed trace older than 14 days is deleted when FlightDirector starts, even with logging off, so one written with Include content does not stay for months. The Assistant log takes tokens and passwords out of the prompts it records, as the activity record does (#622).
- **The board stops waiting on a daemon that does not answer.** A request that gets no answer within a minute (five and a half for starting a flight or mission, or removing a worktree, where git may write a whole checkout) now fails with "FlightDirector did not answer in time" instead of leaving a button or the start screen waiting. A prompt sent again with **Send when it finishes** moments after it was typed, as when a phone's link drops before the answer, is no longer queued a second time (#620).
- **A board that keeps crashing says so.** After three crashes in a minute the board no longer stays blank: a message says your flights keep running and offers Reload or Quit. A daemon that starts with a broken ready line is stopped, and the error no longer quotes the line (#619).
- **daemon.log says more when something fails.** A refused request to a Director's or the Assistant's tools, a failed clone (with any sign-in in its URL taken out), and a detailed trace that cannot be written (and once it can again) each leave a line. Errors on a mission's path name the mission or flight. A mission's cleanup that runs out of tries says so in its log, and an "Allow like this" rule that could not be saved is logged as allowed once (#618).
- **Quit keeps more and leaves less running.** Quit now waits for a repo's defaults, the Assistant's answers about idle flights, and its log to be saved. It waits a few seconds for the daemon to stop, and ends it if it has not, so a stuck daemon no longer runs on with no window. A landing cut short by Quit is known as done at the next try even when all its work was the Flight Director's own (#617).
- **Mission bookkeeping is tighter.** A mission's log says once, not at every start, that FlightDirector stopped while a member was mid-turn. A Director cannot land while a member resumed after such a stop has not finished its turn, and is told which. A permission card is no longer raised for a mission's edit that Claude Code stopped waiting on while it was checked. The Assistant can no longer ask an ended mission for changes or to land. Two members started at the same moment are no longer counted twice against the mission's member limit (#612).
- **New launch clears Claude in Chrome.** Picking New launch after opening a saved launch that used Claude in Chrome reset every other option but kept that one ticked (#613).
- **git runs with the same clean environment as gh.** The git the app runs (clone included) no longer inherits the variables of a flight or Claude Code terminal FlightDirector was started from, nor a `GIT_DIR` or `GIT_WORK_TREE` that would point it at another repo (#614).
- **A repo at the root of a drive asks for a worktree folder.** For a repo at `P:\` (a `subst` drive, say), worktrees went into a `.flights` folder inside the repo itself. A worktree start there now asks you to choose a worktree folder in Settings. Folder names such as `COM¹`, `CONIN$`, and `CONOUT$`, which Windows also reserves, are refused for clones and changed for worktrees, as `CON` already was (#615).
- **Emoji and CJK text are cut cleanly.** A row's summary, a permission card, a member's report, a feedback title, or a mission name cut at its length could end in half an emoji, shown as a replacement character. A goal in Chinese or Japanese now names its mission up to its first full-width stop or colon, and a long one ends at a whole phrase. daemon.log no longer shows replacement characters where a character arrived in two pieces (#616).
- **The Assistant is told how to approve a plan.** Its tool's description named the wrong argument, so its first approval could fail and need a second try. The prompt tools also now say which flights take a prompt (idle, done, scheduled, paused, or in background with only shells running), and that a flight with a subagent at work is refused or its note held (#627).
- **The installer says it is for x64.** The README and the website now say Windows 10 and 11 on x64 (Windows 11 on ARM runs it under emulation, untested), and `pnpm package` builds for x64 on any machine, since only node-pty's x64 files ship (#628).
- **Opening a window with many tiles no longer stalls the daemon.** When a window opened or the board reconnected, every tile's whole screen was rebuilt in one go, about 10 to 40 ms each, with no hook answered meanwhile. Each is now handled in a turn of its own, so hooks and output go on between them (#595).
- **A broken release says so instead of "up to date".** If the newest release's tag or `update.json` was not one an app can update from, every installed app said it was up to date, with nothing in Settings or daemon.log. Settings, Updates now says what is wrong with that release, and daemon.log keeps the real reason a check could not reach GitHub (#594).
- **Electron main's errors show in Settings, Logs.** A failed update check or install, a window that did not load or stopped responding, a crash, Tailscale Serve failing, or an exception in main was written to daemon.log, but Settings, Logs said there were none and Copy diagnostics left them out. They now count there too (#593).
- **The board's own caught failures reach daemon.log.** A message from the daemon the board could not read (other than a flight list, which already raised a notice), a saved layout the board could not restore (and then replaced with a preset), and the error the start screen shows were kept only in a console the installed app does not open. Each now reaches daemon.log and Settings, Logs, by kind only, never what the message carried (#592).
- **Wrong pairing codes and refused phone tokens are logged.** A wrong pairing code, a pairing ended by too many of them, and a request with a phone token that opens nothing (a removed phone's, or one from another tailnet login) left no line in daemon.log, and the code just went away from Settings, Phone. Each is now in daemon.log (by a short digest of the tailnet login, never the login, the code, or the token), and Settings, Phone says why a code went away (#591).
- **The Assistant is told when gh could not list a repo's issues.** With gh missing, signed out, or offline, its `list_issues` answered with no issues, so it could tell you a repo had none. It now gets an error saying gh could not be asked, and gh's runs appear in the detailed trace as git's do (#590).
- **A landing that fails shows why on the board.** When the Flight Director's land failed because git could not do what the daemon asked (a held lock, a timeout, an unreadable checkout), only the Director was told. The mission view and its log now say so too, as for a refusal (#589).
- **An edit that could not be checked is told, not just let through.** When checking a mission member's edit against file ownership failed with an error, the edit went ahead and only a line with no flight or mission in it reached daemon.log. The mission log and the Flight Director now hear of it, as for a check that came too late, and the Assistant's log says when its own guard could not check a call (#588).
- **A mission is not lost for one unreadable detail.** When missions.json had to be repaired, a mission with one optional detail the app could not read (its last check, when it paused, its leftover folders) was dropped whole, and with it what its cleanup and its flights' resume need. Only that detail is dropped now (#587).
- **One bad entry no longer clears your hands-off folders.** When settings.json held one entry the app could not read in a list inside a section, such as a hands-off folder that is not a full path or a quick action in a group this version does not have, the whole list was dropped and saved that way, so the Assistant could act again on flights you had kept to yourself. Only the bad entry is dropped now (#586).
- **A worktree git never finished making is not reused.** When `git worktree add` was stopped part way (its time ran out on a large repo, or the app stopped), git left the worktree locked and maybe half checked out, and the next launch with that name started Claude in it as if it were whole. That is now refused with what to run to remove it, and removing a locked worktree says it is locked rather than failing with git's message (#585).
- **A dead network share no longer slows every flight.** Checking folders on a share that had dropped kept the daemon's few file threads busy until Windows gave up, so saves, flight starts, and mission edits on local disks waited or were refused as slow. The daemon now has more of those threads, and a share that did not answer is not asked again for 30 seconds (#584).
- **The Assistant's click is never done after it was told it failed.** When the board was slow to answer, a click, typing, or key the Assistant asked for could still land after the daemon had told it the window did not answer in time, and its retry then did it twice. Each request now has one deadline, inside the daemon's wait, past which nothing is sent (#583).
- **Phone access that cannot save its port stops cleanly.** When the phone listener had to take a new port and `devices.json` could not be written (a full disk, a read-only file), it left its listener open and tried again at once, without end, opening a new one each time. It now closes the listener, says why in Settings, Phone, and tries again when you turn phone access off and on (#582).
- **Worktrees work in deep repos.** A worktree sits a few folders deeper than the main checkout, and a mission member's folder name could run to 160 characters, so in repos with long paths (common in Java and .NET) git failed with "Filename too long". The daemon now runs git with long paths on, and cuts a worktree folder's name to 40 characters with a short code that keeps it apart from others (#581).
- **Shortcuts work on non-Latin keyboard layouts.** With a Russian, Greek, Hebrew, or Arabic layout, Ctrl+C on a selection in a tile interrupted Claude instead of copying, Ctrl+V did not paste, A and D did nothing on a permission card, and Ctrl+Z did not undo a Close. They now go by the key pressed, while Latin layouts such as AZERTY keep the letter printed on the key (#580).
- **Branches with accented or non-Latin names work.** In a repo on a branch such as `développement` or `разработка`, no mission could start (it said the repo was not on a branch), and such a branch could not be a worktree's branch or base. Branch names now take letters of any script, as git does (#579).
- **Missions and members named in other scripts get their own branches.** A mission or member name in Cyrillic, Chinese, Japanese, or another script left nothing for its branch name, so every such mission in a repo shared one branch: a second one was refused, and a plan with two such member names was too. A name with letters outside ASCII now gets a short code of its own in its branch name (`constellation/group-fd8f2fe8/landing`). A mission with such a name, or with an accented one, that is still running when you install this version keeps its old branch names, so land or abandon it first (#578).
- **Changing a new mission's repo takes that repo's defaults.** Picking another repo with Change... kept the first repo's base branch, test command, instructions, mode, model, and cap in the folded Advanced section. What the first repo filled in is now replaced by the new repo's (or the Settings defaults), while anything you changed yourself stays (#577).
- **Starting a mission keeps old missions that are not done with.** Past 100 missions, starting one forgot the oldest even when its cleanup had not finished or its flights waited in the resume banner, so its worktrees and branches were never removed and those flights could not be resumed. Such a mission is now kept until Remove from history would take it too (#576).
- **A plan waiting for changes says so.** After Change..., the plan card kept offering Approve, which was always refused, and if FlightDirector stopped before the Flight Director heard about the changes it never did. The card now says it waits for the changed plan, with Approve off (or that a new plan replaces one you approved), and the Director is told again at the next start (#575).
- **A subagent behind many shells still holds a flight's prompts.** A flight that ended its turn with five or more background shells listed before a running subagent was treated as ready for a prompt, so one could be typed while the subagent's own turn was about to start. The subagent is now always kept in view, and the flight waits for it (#574).
- **The installer's third-party notices are complete.** THIRD-PARTY-NOTICES.txt now carries Monaco's own notices for the code it includes, the Windows Terminal binaries node-pty ships (conpty.dll and OpenConsole.exe), the codicon font Monaco uses, and xterm.js's real copyright holders for its headless package (#600).
- **Copy diagnostics takes out names with the Turkish İ.** A Windows user, PC, flight, repo, or mission name with a capital İ was never found, so it stayed in the report and the error list that say names were replaced. It is now found in any case (#597).
- **Turning Include content off keeps it out of Copy diagnostics.** The report carries the last minutes of the detailed trace, and lines written while Include content was on kept what you typed, your prompts, and terminal output whole, even after you turned it, or logging, off as the app advises before sharing. Those lines are now dropped when you turn either off (#596).
- **A question left open stays waiting on you.** A flight whose question had waited about a minute turned done, so a Director's note, the Assistant, or a queued prompt could be typed into the question and answer it, and after you answered it the flight kept showing done while it worked. It now stays needs-you until you answer, then shows as working (#573).
- **Remove from history waits for a mission's cleanup.** Removing a mission that had landed or been abandoned, before its cleanup had finished, left its worktrees and branches behind for good, with nothing in the app to remove them. A flight of it waiting in the resume banner could also still be resumed, as part of a mission that no longer existed. Remove from history now says why it cannot remove such a mission yet: a flight of it waits to be resumed, or its cleanup has not finished. A flight of a removed mission can no longer be resumed (#561).
- **More secrets taken out of the activity record and diagnostics.** A password or token set in a command, such as `DB_PASSWORD=...`, `PGPASSWORD=...`, `$env:GITHUB_TOKEN = "..."`, `mysql -p...`, `--password ...`, `curl -u user:...`, or a Basic `Authorization` header, was kept as it was in a flight's activity record and could reach Copy diagnostics. They are now replaced like the other secrets (#562).
- **A failed conflict check no longer hides a conflict.** When git could not finish a mission's conflict check (it timed out, for example), the board showed the two members as merging cleanly until the next check, and daemon.log could not say why it failed. The board now keeps what the last check found, and daemon.log gives one line with how git ended (#569).
- **Go to file works in very large repos.** In a repo with a few hundred thousand files, or a folder inside a home folder that is itself a repo, Go to file failed with an error. It now shows the first 20,000 names, tracked files first, and says the list was cut (#570).
- **A window that fell behind catches up again.** After a window stopped reading for a moment (a pop-out or a phone on a slow link, a laptop waking) with many busy tiles, it could get stuck receiving every tile's whole screen again and again, never live output, while the daemon stalled each time it sent them. It now catches up one tile at a time, as fast as the window reads (#565).
- **Your input in any window stops the Assistant.** While the Assistant was using one window of the app, a key or click of yours in another (a pop-out, or the board while it used a pop-out) did not make it stand down. Now input in any of the app's windows does (#564).
- **The Assistant's right-click on a tile only copies.** A right-click on a tile with nothing selected pastes, as in Windows Terminal; one the Assistant sent did the same. It now pastes only for you.
- **Notes and first prompts are always typed as prompts.** A Flight Director's note to a member, and in Full the Assistant's first prompt for a new flight, could start with `/`, `!`, or `#`, which Claude Code reads as a command rather than a prompt. Both are now refused, as the Assistant's other prompts already were.
- **The Assistant types into flights only through its prompt tools.** Using the window in Full, it could click a flight's tile and type there, and use the row, tile, and cards of a flight you marked Hands off. A flight's terminal now takes no keys from it (clicking a tile to look at it still works), and a hands-off flight's row, tile, tab, pop-out, and cards are yours alone, as the Assistant's tools already treated them.
- **The Assistant does not look at Settings, Phone or Logs.** Its look at the window is refused while either page shows, and it cannot open them, as with the rest of what is yours alone there.
- **"Allow like this" reads a shell command as the shell will.** A command whose program or subcommand held a wildcard, a `~`, or a curly quote could be offered a rule under a spelling the shell turns into another program. Such a command now gets a card each time.
- **A mission's edit rule leaves Claude Code's own files alone.** An "Allow like this" rule for edits in a member's worktree also covered the worktree's `.claude` folder, `.mcp.json`, and `CLAUDE.md`. An edit to those now always gets its own card, as one in `.git` does.
- **Repo defaults are held like settings.** The daemon now reads `repo-defaults.json` once and keeps its own copy, changed only from Settings, Repos, as it already did for settings. The folder paths Electron main gives the daemon are no longer passed on to flights, and the Assistant's own session is kept from the app's data folder by its short name and real path too.
- **The Assistant's turns start only when something is sent to it.** Its per-turn limit on actions, and the turns in its log in Settings, now start a new turn only when you, the repeat, or a report note sent it something, not on every prompt event its session reports.
- **Clicking a flight puts the keyboard in its terminal.** Clicking the row of a flight whose tile was already the active one left the keyboard on the row, so Enter (to answer a question, say) clicked the row again and never reached Claude Code. Its terminal now takes the keyboard every time (#558).
- **Mission cleanup comes back for a folder it could not delete.** When a file in a mission's worktree was still held, git dropped the worktree but its folder stayed, and the next cleanup pass no longer saw it and called the mission cleaned up. Cleanup now remembers such a folder, tries it again on later passes, and names it in the mission log until it is gone (#559).
- **The Assistant can close a flight left waiting on an old question.** A flight whose only open item was a question Claude had asked the user stayed needs-you, and the Assistant's close skipped it every time, while it could stop the same flight without asking. Now it can close such a flight, always after a card that names the open question, and stopping any flight that waits on you also asks first (#557).
- **An Assistant card goes when the Assistant stops waiting.** Claude Code gives up on a tool call well before a card's ten minutes are up. The Assistant was then told its action failed, but the card stayed, and a later Allow still did it. The card now goes as soon as the Assistant stops waiting for it (#554).
- **A plan waiting for changes cannot be approved.** Approving a plan after asking for changes to it told the Flight Director to start and to change the plan at the same time, and its revised plan then quietly took the approval back. Approve now says to wait for the Director's changed plan, and when a new plan replaces an approved one, the Director is told you must approve it again (#556).
- **A flight with a background shell can be sent a prompt.** A flight whose turn ended while a shell it started kept running (a dev server, a watch loop) stayed in background, and no prompt from the list view, the Assistant, or a Director could reach it for as long as the shell ran. It now takes a prompt as an idle flight does. One with a subagent still working waits for it, as before (#555).
- **A mission says when a crash or Quit cut its crew off.** Members resumed after the app stopped in the middle of their turns came back idle, so the mission showed as integrating and its Flight Director was never told their work was unfinished. The mission log now says which members were cut off, the Director is told to send them on, and the mission shows as working until they are (#553).

## 1.18.1 (2026-12-15)

1.18.0 was tagged but never published: its installer build stopped on a packaging check. Everything below ships in 1.18.1.

### Changed

- **Defaults for each repo.** A new **Repos** page in Settings keeps defaults for the repos you work in: a base branch, a worktree folder, a test command, members at most, a permission mode, and standing instructions for the Flight Director of missions there. It lists the repos you have used, and **Add repo** picks another. When you add a folder in the Launch dialog or pick a repo for a new mission, the fields start from that repo's defaults, and you can still change them for that start; the Assistant's launches and missions take them for whatever they leave out. The Director of every mission in the repo gets its instructions, whoever starts the mission. They are kept in FlightDirector's own data, never in the repo, and only at the PC: a phone cannot read or change them. (#511)
- **Mission history shows more, filters, and removes.** Each past mission now shows its repo's folder and how it ended (landed, abandoned, or stopped) beside its name and date. A filter box at the history's heading narrows it by name, repo, or outcome. A past mission's view has **Remove from history...**, which asks first and then forgets the mission and deletes its log; it cannot be undone, and it is done at the PC only (#444).
- **Pause a mission.** The mission view has **Pause mission**: nothing is stopped and no work is lost, but the Flight Director cannot start or message members, or land, until you press **Resume mission**. What FlightDirector would tell the Director meanwhile is kept and given to it together when you resume. The sidebar and the mission view say the mission is paused. Pausing and resuming are done at the PC only (#510).
- **Require a check before a mission lands.** A new option under Advanced when you start a mission, **Require a recorded check before landing**, off by default. With it on, the Flight Director must record what it ran on its branch's final commit, and what it showed, before it can land; a check of an older commit does not count. FlightDirector never runs the tests itself. The mission view shows the last check recorded (#510).

### Fixed

- **Stopping a flight ends what it started.** On Windows, stopping a flight (Stop, Stop and close, the Assistant's stop, a mission's cleanup, or Quit) ended its `claude` but left the background shells it had started running, with everything they launched: loops that kept opening windows, servers holding ports, builds still writing into a worktree. Now the flight's whole process tree is ended, and daemon.log says how many processes went with it (#552).
- **No crash when several flights stop at once.** The daemon could die with a native crash while stopping or closing several flights together (Tidy up, a mission's cleanup, Quit), ending every flight on the board. It came from a race in the terminal library's Windows code, now fixed by moving to the version that locks it; stopping a flight also no longer goes through the call that raced (#551).
- **daemon.log no longer holds a phone's login.** Pairing a phone wrote its tailnet login, an email address, to daemon.log, and each phone's actions were logged under the name you gave it. Phones are now named there by the start of their device id only. A daemon.log or daemon.old.log from before this version may still hold a login; you can delete them (#560).

## 1.17.2 (2026-12-15)

### Changed

- **Mission members ask the Flight Director.** A member with a question about its task posts it to the Director instead of asking you in its own tile, so questions come to you from one place, the Director, and none waits unseen outside the mission (#516).
- **The Assistant leaves a mission's crew to its Director.** It can still prompt or stop a running mission's Flight Director, but no longer prompts or stops its members: it is pointed at the Director instead, so the Director stays the one steering its crew and a member it stopped is known to have been left out on purpose (#532).

## 1.17.1 (2026-12-15)

### Fixed

- **Cleanup says what it kept.** When a mission landed and every member's worktree had uncommitted files (a game engine's import files, say), cleanup kept them all, rightly, but logged nothing, so the mission log never said the crew was still there or why. Its first pass now names each worktree it kept and the reason (#550).
- **No false "Refused" in a mission log.** When the daemon was too busy to answer a member's edit check within Claude Code's 2 seconds, Claude Code went ahead with the edit, yet the log and the Director were told it was refused. Now they are told the edit could not be checked in time and went ahead, naming the file and any owner, so the Director can look at it (#548).
- **The daemon says when it stalls.** If the daemon is blocked for more than a second, when no hook can be answered and Claude Code goes on without its checks, daemon.log now says for how long, with how many flights there were, the memory in use, and what was in progress, and Copy diagnostics counts the stalls. A permission rule's check of where an edit really is no longer blocks the daemon (#549).
- **A busy board costs the daemon far less.** Each flight's details were kept in a form that was slow to copy, and the daemon copies every flight for each part of it that follows the board, on every change. With 50 flights a status change took about 2 ms of the daemon's time; it now takes about 0.03 ms (#432).

## 1.17.0 (2026-12-14)

### Changed

- **A record of what each flight did.** FlightDirector keeps a short record for each flight in its data folder: the commands it ran, the files it edited, its turns, and how each permission was decided, with tokens and other secrets taken out and never a prompt, reply, or file's contents. It is capped at 2 MB a flight and removed when you close the flight; Settings, Logs turns it off (#517).
- **Read the logs in the app.** Settings, Logs shows the detailed trace as a timeline, newest first, with the same filters as `pnpm logs` (a run, an id, the part of the app, the level, since), and the end of daemon.log, so the installed app needs no clone of the repo to read them (#520).
- **The Assistant log, by turn, with filters.** Settings, Assistant shows the log grouped by the Assistant's turns, each saying who started it (you, the repeat, or a report) and how many refusals and cards it had. A filter shows only its decisions in Full, its refusals, or its failures, **Older** reads further back, and lines new since you last looked are marked (#542, #442).
- **The Assistant reads a large board in one go.** A new read, `board_digest`, gives it each flight that needs a decision once, grouped by what would come next (failed, waiting on the usage limit, finished an issue, finished, idle, ended), what waits on you, and counts of the rest, within a set size. *What's next?* and *What needs me?* use it, so a check on 20 or more flights takes one read instead of several (#541).
- **The Assistant shows you a batch before it acts.** Starting several flights, prompting many, or closing finished ones can first be previewed: every check runs and the Assistant gets exactly which flights it would act on, which it would skip and why, and whether you would be asked, with nothing done. The quick actions that confirm a batch show you that list in their question (#543).
- **The Assistant hears back from the flights it prompts.** It can ask for a report when it prompts or starts flights, end its turn, and get one note from FlightDirector once they have finished, need you, or ended (at most 30 minutes), instead of checking on them in a loop. The note waits while the Assistant is busy or you are writing to it, and the turn it starts runs at Limited. *Check every flight's tests* uses it (#534).
- **Record a bug.** One click in Settings, Logs logs at Debug for 15 minutes, or until you stop it, then goes back to your setting by itself, even if you close the window. The flight list's foot counts it down, and **Copy diagnostics for the recording** copies the report with what was logged in that time (#521).
- **The daemon's errors show in the app.** When the daemon hits an error and carries on, the flight list's foot says how many in amber, and Settings, Logs lists the last ten, newest first, with paths, names, and tokens removed as in Copy diagnostics. Opening the list clears the count (#524).
- **Keep flights to yourself: Hands off for the Assistant.** A flight's row menu has **Hands off for the Assistant**, and Settings, Assistant a list of folders. The Assistant still reads those flights, marked hands off, but never prompts, stops, closes, resumes, or starts one there, and never answers their cards or moves their missions, in Full too; a batch skips them and says why. Only you set it: the Assistant can neither click the item nor change the setting (#538).

### Fixed

- **A turn you stop with Esc ends at once.** It sent no `Stop`, so a flight showed working, or needs you, for about a minute until Claude Code's idle reminder. Claude Code 2.1.335 and later send an `Interrupt` hook, which now ends the turn: idle when you stopped it, its cards cleared, and a prompt you queued typed. An MCP server asking you to open a URL, and Claude Code waiting on you in a running turn (`agent_needs_input`), now show as needs you; a turn Claude Code starts by itself is marked in the detailed trace (#547).

## 1.16.6 (2026-12-14)

### Changed

- **The Assistant asks before acting too much in one turn.** Past 20 acting calls, or 30 flights named, in one turn, its next action waits on a card, "Go on acting this turn", in Full too; Allow lets the rest of that turn go on. A turn the repeat started gets 5 calls or 10 flights. Reading the board never counts (#539).
- **Answer permission cards from the keyboard.** `Ctrl+Alt+P` moves focus to the first card waiting on you; on a focused card, `A` allows, `D` opens Deny, and Up and Down move between cards. The keys act only on the card that has focus (#527).
- **A shell command's card says what it may do.** Tags on a Bash or PowerShell card mark a command that deletes or overwrites files, names a path outside the flight's folder, writes to git, or reaches the network, so you can tell at a glance from the flight list or a phone. They are a hint read from the command's text, and change nothing about what asks (#505).
- **Slow hook answers are logged.** Claude Code goes on without a hook that has not answered in 2 seconds, so a late answer from FlightDirector would let a call through unchecked. An answer slower than half a second is now in the detailed trace, one past 2 seconds is said in `daemon.log`, and Copy diagnostics lists the slowest by event and time (#522).

### Fixed

- **The Assistant remembers "Leave it" and "Ask me later" across a restart and a resume.** Your answers about idle flights were kept in memory by flight id, so a restart, or resuming a flight, made the next check ask about them all again. They are now kept by the flight's Claude session and saved with the Assistant's own record; a flight's status changing still ends its answer (#536).
- **A flight whose turn ended while background work still runs is not shown as done.** When Claude starts a subagent or a shell command in the background and ends its turn, Claude Code starts another turn by itself once that work finishes. The flight showed done, raised a done toast, and the Assistant offered it for a next prompt or for closing. It now has its own status, **background**: a blue ring, sorted after working, with its row naming what still runs ("Sleep 20 and reply, 1 shell"), no toast, and a mission with a member in it is still working (#544).
- **A flight with a schedule set is not shown as done.** A flight that set up `/loop`, a wakeup, or a cron ends its turn, and Claude Code starts its next turn by itself later. It showed done, then idle, and the Assistant offered it a next step or a close. It now shows **scheduled**: a dashed ring, its row saying it starts again by itself, with no done toast. You can still send it a prompt (#546).
- **A flight waiting to continue after the usage limit is not shown as done.** Once **Continue at** is set, the flight shows **paused**, an amber ring, until the continue is typed, and is not offered to the Assistant as finished. If Claude Code resumes the session itself after the limit, FlightDirector's own continue is dropped, so "continue" is not typed twice (#545).

## 1.16.5 (2026-12-13)

### Changed

- **A permission card for an edit shows the change, not only the file.** Edit, MultiEdit, Write, and NotebookEdit cards show what the call replaces and what it writes as a small diff, folded when long, so you can answer without opening the tile; the Assistant reads it too (#439).
- **A screen reader hears when a flight needs you while the app is in front.** Houston's toasts wait until the window is not focused, and the board's red dots and cards were not announced; a hidden status line now says which flight needs you and what it waits on, one line for several at once, and finished flights when done toasts are on (#441).
- **Copy diagnostics says which features are on.** One line gives the Assistant and its level, the repeat, phone access, detailed logging, and counts of saved launches and your own templates, never a path or a name (#523).
- **The Assistant tells apart flights that share a name.** Its cards, answers, and log add the repo's folder name, or the folder, when another running flight has the same name: "Typed to api (billing)", not "Typed to api" for one of three (#540).

### Fixed

- **The Assistant never starts two flights on one issue when its starts overlap.** Two starts at once, or a start whose card you answered after you put a flight on the issue yourself, could both go through, and two overlapping starts could pass 12 running flights without asking (#528).
- **A cancelled clone leaves no folder behind.** On Windows, the helpers git starts could hold the new folder open for a moment after Cancel (or Quit) stopped git, so the half-made folder stayed; it is now tried again for up to about 9 seconds (#493).
- **Find in files shows the first hit when it is one very long line.** When git grep's output passed the limit before its first line ended (a minified file, say), the search showed no hits at all; it now shows that line, cut (#471).
- **The Assistant's Tidy up finished flights closes what you pick, with one question.** It could only close flights that had already exited, so it failed on the finished flights it was for, or asked one card per flight; a new `close_flights` stops and closes them together after one card (#533).
- **The Assistant leaves a running mission's flights to their Flight Director.** A member that finished or needed you was reported like any other flight, so the Assistant offered to prompt it behind its Director's back; now it is reported under its mission (#530).
- **The Assistant no longer asks about flights that go on by themselves.** A flight stopped at the usage limit with a continue scheduled, or one whose first prompt was not typed yet, looked idle and undecided, so every check asked about it and a repeat fired each time; the Assistant could also type into a usage-limited flight, which failed at once. Now its reads say why a flight is idle, and it does not prompt one until the limit resets (#531).
- **The Assistant's checks are smaller on a big board.** A flight that just finished was listed twice in one check, as finished and as idle, and every check that read the board carried the whole history of up to 100 ended missions; now each flight is in one list, and only missions not over are sent, with a count of the rest (#537).
- **The Assistant asks before a resume takes the running flights past 12, as a start does.** Resuming an exited flight, or one from the last run, never asked, so it could start the last run's flights one after another (#535).
- **The Assistant sees the flight on an issue from any folder of its repo.** A flight in a package folder of a repo, and a worktree flight of it, were taken for other repos, so the Assistant could start a second flight on an issue one already had (#529).

## 1.16.4 (2026-12-13)

### Changed

- **The mission goal templates give the Flight Director clearer instructions.** Each one now says how to read its inputs, how to split the work so no two members share a file, how to show each change works, and what to report after landing. Dependency upgrades keep the lockfile with one member, issue fixes use `Fixes #<number>` and a changelog line, Docs runs every command it keeps, and New feature and Refactor a module ask when their blank is left empty (#514).
- **The Assistant's quick actions ask first, and say what they read.** Check every flight's tests now asks before it prompts anyone, Tidy up finished flights asks with the question picker, actions that reach many flights leave a mission's own flights to its Director, and Work several issues at once... stays within the running-flight limit and leaves out issues likely to touch the same files (#515).
- **A mission's members get the goal's rules.** A member sees only its own task, so the Flight Director now puts in each task what the goal asks of every member, and a member may run the package manager or formatter its task needs on the files it owns.

### Fixed

- **The Git view never shows the last flight's repo under the next one.** Moving to another flight showed the previous branch, changes, commits, and pull request until the new one was read, and a click there opened the old files against the new flight (#479).
- **A layouts.json that had to be recovered keeps more.** The heights you dragged sections to, and whether you dismissed the note that the Assistant is on, were reset when the file was repaired (#480).
- **The next start says rightly whether an update took.** The version written down before the installer ran came from the latest check, which a check during the download could change or blank, so the next start could say an update did not finish when it had, or say nothing (#484).
- **A flight with two subagents asking the same thing stays red until both are answered.** Answering one subagent's card, or its call running, took the other's identical call off too, so the flight showed working while a prompt still waited on you (#489).
- **The Git view shows the pull request of the branch checked out now.** After a switch to another branch, it showed the old branch's pull request for up to 30 seconds (#490).
- **A mission's log keeps every commit on its branch.** When reading them failed for a moment (git busy with a lock), those commits were never written to the log (#491).
- **daemon.log keeps being written when it cannot start a new file.** If daemon.old.log was held open (an antivirus scan, an editor showing it), every later line of the daemon was lost; it now goes on in daemon.log, and a new file is tried again a minute later (#492).
- **Settings, Phone says when Tailscale could not stop, and never locks up.** Turning phone access off hid Tailscale's error at once, and a failed call to Tailscale left every control on the page disabled until Settings was closed (#498).
- **The Files editor drops its warning once the file on disk is back as you opened it.** After an undo or a checkout put the file back, "This file changed on disk" stayed on screen (#499).
- **A landed mission is cleaned up when its Flight Director ends.** If nothing changed on the board between the landing and the Director's exit, its worktree and landing branch stayed on disk until the app restarted (#504).

## 1.16.3 (2026-12-13)

### Fixed

- **A mission member never starts twice, or past its crew size.** A member resumed, or another started, while its worktree was being made is now seen before it starts. A landing whose base branch moved at the last moment is refused with the reason in the mission's log, instead of failing with no record (#501).
- **A worktree is never shared or removed under a running flight.** Two starts that reuse one worktree at once no longer both start in it, and Remove worktree and a mission's cleanup keep a worktree a flight started in while its changes were being read (#502).
- **A mission that is over stays over.** Its plan can no longer be approved or changed, and its members' last turns and held notes are no longer typed to a landed mission's Director or written to its log (#488).
- **Conflict and merged marks are right for a constellation across several repos.** Every check of a flight's branch ran in the first flight's repo, so flights in another repo showed nothing, or another repo's results when branch names matched (#487).
- **A worktree folder written with a Windows short name works everywhere.** With one like `C:\Users\JANEDO~1\wt` as the folder for launch worktrees, Settings, Worktrees listed none of them, Remove could not find them, and a mission's cleanup left a folder behind (#483).
- **A setting or a repeat that could not be saved is not used.** When writing settings.json failed, the daemon still went by the failed change for the rest of the run, and setting or stopping the repeating quick action took effect though it was never saved (#478).
- **Keep Full and a saved repeat survive a settings save right after start.** A save that came before the daemon had read settings.json wrote it without them, so the board never asked whether to keep Full or the repeat (#503).
- **The Files view in a worktree notices a file you add to git**, so it is no longer shown dimmed as ignored for up to a minute. A save over a file that grew past 2 MB since it was opened is refused without reading it all (#500).
- **Jumping to a flight from the list view shows its tile.** A toast or the tray, the next-flight hotkey, the switcher and its search, Go to tile on a card, the sign-in, a mission's view, and a file, diff, or review from the side panel now leave the list view, instead of opening the tile hidden behind it (#497).

## 1.16.2 (2026-12-13)

### Fixed

- **A mission member's edit named with a `\\.\` path is checked like any other.** File ownership and the rule that a member edits only in its own worktree now know the device form of a Windows path, and the edit is recorded in the flight's touched files (#473).
- **A turn the repeating quick action started stays at Limited until a prompt of yours reaches the Assistant.** A prompt it skipped because it was working, or one you queued for the end of its turn, no longer lifted the limit while that turn ran (#474).
- **The Assistant cannot reach its own commands through the command palette.** Go to the Assistant, Pop out the Assistant, and its quick actions are the user's alone, as Quit is: protected, and not offered or run there while the Assistant uses the window (#496).
- **Signing in to Claude Code is yours alone.** The sign-in flight's row, tile, tab, and pop-out, and the controls that start the sign-in, are protected from the Assistant's window control, and turning Tailscale Serve on or off is refused while the Assistant uses the window (#482).
- **Your own click or key stops the Assistant while it types in the app.** Typing with window control did not count as using the window, so input of yours during it, or a while after, did not make the Assistant stand down (#494).
- **Clone refuses more addresses it should not take.** An scp-like address whose host starts with `-` or `.`, and one with the DEL character, are refused. A clone whose git could not start says why and leaves no folder behind, every time (#495).
- **The Assistant's search of terminal text leaves out the sign-in flight**, as its other tools do, so what `claude auth login` printed is not in what it finds (#477).
- **Copy diagnostics leaves out paired phones and tailnet logins.** A phone's name, and a login that is not an email address (`user@github`, `tag:...`), are replaced by placeholders, and the detailed trace no longer records the login of a phone that is not paired (#476).
- **Copy diagnostics works with detailed logging on.** The report holds as much of the recent trace as fits, newest first, and says how many events it left out; before, a long trace made the copy fail (#475).
- **A landed mission's Flight Director can be resumed after Quit.** Its worktree and branch were kept for it, but Resume refused it because its mission was over. A resume also now sees a flight running in a folder of the same worktree, or one that started there while it was getting ready (#485).

## 1.16.1 (2026-12-13)

### Fixed

- **The Assistant's guard covers more spellings of the app's files.** A shell command naming `assistant.json` or `assistant-log.jsonl`, an edit or read through a `\\?\` path, and a Glob whose pattern reaches the logs folder are now refused like the others.
- **Allow like this makes no rule it should not.** A program that runs or writes from its arguments reached through a folder (`/usr/bin/sed`, `C:\Windows\System32\curl.exe`), and a subcommand in quotes (`git "config"`, `pnpm "exec"`), no longer get a rule, and such a rule already in a mission's record is dropped when read.
- **The Assistant asks before cloning into the app's own data, in Full too.** And a worktree folder or clone target that does not exist yet under a link or junction to the app's data is now seen for where it goes.
- **On a phone, diffs open, Start a mission like this... works, and Remove takes a folder off Recent folders.** Each was refused by the phone listener (403).
- **Removing a phone, or turning phone access off, takes effect even when devices.json cannot be written.** Its connections close at once and the error is shown; before, a failed write left the phone connected.
- **Quit stops a clone in progress and removes its half-made folder**, waits for the last write to devices.json, and writes the detailed trace's last events before the daemon exits.
- **The Assistant can start flights for the same issue number in two repos at once.** One start refused them as two flights on one issue.
- **A branch diff in Review follows its base.** When the base branch moved and the flight's branch did not, an open diff kept comparing against the old base.

## 1.16.0 (2026-12-13)

### Added

- **Save running flights as a launch.** A flight's row menu and the selection bar have **Save as launch...**: Launch opens filled in with those flights as rows (their folders, names, colors, and worktree branches, with the shared options from the first of them), ready to name and save. The Assistant, a mission's Director and members, and the sign-in flight are left out (#443).
- **Diff tabs can show inline, or hide unchanged lines.** A diff's bar has **Side by side** / **Inline** and **Hide unchanged**, remembered across restarts, so a narrow tile shows one column and a long file only its changes (#445).
- **A window that cannot be drawn says so, with Reload.** An error that broke the board or a pop-out used to leave a blank window; it now shows what failed and **Reload**, and your flights keep running (#463).
- **daemon.log says much more of what went wrong.** A flight that crashed or never got its hooks, a launch whose worktree could not be made, a hook the daemon refused or could not read, Electron main's own errors, a window that failed to load or stopped responding, why the Claude Code sign-in is unknown, what an update installed or why it did not, and each run's version and how it stopped (#461, #462, #463, #464, #467, #468, #469).
- **Detailed logging covers git, missions, and errors.** The trace now has every git command, every line of a mission's log (so `pnpm logs --mission` shows a mission from start to cleanup), every daemon error and warning on the timeline, and how each permission card ended. A failed tool call of a Director or the Assistant shows as one, and a member that could not start is in the mission's log (#465, #466).
- **Copy diagnostics after a daemon restart says how the last one ended** (#470).

### Changed

- **Detailed logging keeps at most 100 MB a run.** A run left logging for days could fill the disk; past five 20 MB parts its oldest goes. The amber **Logging** marker now shows at every level but Off (#453).
- **A mission member's edit is refused when where it really leads cannot be read in time.** Edit hooks now read real paths without holding up the app; one on a share that has gone slow is refused with a reason that says to try again, instead of possibly letting a junction into another worktree past the check (#432).

### Fixed

- **File links in a tile read a path from the flight's own folder.** In a flight started in a subfolder of its repo, `src/index.ts` linked the repo root's file, or nothing. Paths on a share and folders with spaces in an absolute path now link too (#450).
- **Continue at... after the reset time has passed continues soon, not tomorrow**, and the palette's **Continue every flight** no longer fails for such a flight (#451).
- **A Recent folder on a share that has gone no longer holds up the Recent list** (#452).
- **`pnpm logs` prints local times**, as `--since` reads them, and stops with a message on a `--level` or `--since` it cannot read (#454).
- **Mission cleanup no longer says a removed worktree was kept** when its flight was closed meanwhile (#459).
- **Phone lines in daemon.log have one timestamp, not two** (#460).

## 1.15.4 (2026-12-12)

### Changed

- **A paired phone can use Find in files, Continue at..., and Cancel queued prompt.** They were shown on the phone but refused there (#427).
- **The Assistant's "using the app" banner is a pill at the bottom of the window.** Above the board it moved every control as it showed and hid (#430).

### Fixed

- **The Assistant in Full can answer a flight's permission card.** Its list of cards left out the id it needs (#414).
- **A setting changed from a pop-out or by the Assistant is not undone by the board.** The board now shows settings saved elsewhere (#415).
- **A queued follow-up is typed after a turn ended with Esc.** It waited for a Stop that never came, and the flight then refused prompts (#416).
- **An Esc during the repeating quick action's turn no longer stops the repeat** (#417).
- **A mission whose members committed nothing is not reported landed** (#418).
- **Cleaning up an old mission never touches a newer one of the same name.** The new one takes the next free name while the old one's cleanup is unfinished (#419).
- **Find in files shows the first hits in a large repo** instead of an error (#420).
- **Fewer full redraws with many flights.** Flight updates that arrive together are one redraw, and the overlap warnings are not worked out again when nothing changed (#421).
- **File links in a tile land on the right text after Chinese, Japanese, or other wide characters; GitHub links work in a pop-out; a terminal hyperlink no longer opens a browser dialog** (#428).
- **Continue at... keeps the date of a reset more than a day away; Start a mission like this keeps a crew you wrote; a file opened again does not jump back to an old Find in files line** (#429).
- **Detailed logging writes no free-text tool argument while Include content is off** (#431).
- **`FlightDirector.cmd` installs dependencies on every run,** so a pull that changed them needs nothing more (#438).

## 1.15.3 (2026-12-12)

### Fixed

- **git and gh come from PATH only.** The daemon looked for them in a repo's own folder first, the way Windows does for a program started by name.
- **A repo's own merge drivers, signature programs, and submodules stay out of the daemon's git runs.** The Git panel, the landing watch, and conflict prediction no longer check a commit's signature, look inside a submodule, or use a merge driver the repo's config names.
- **"Allow like this" is no longer offered for programs that can run another or write anywhere from their own arguments,** such as `sed`, `awk`, `find`, `tar`, `cp`, `tee`, `Set-Content`, and git's `rebase`, `bisect`, `submodule`, `config`, and `clone`, nor for a git command with `--output`, `--upload-pack`, or git grep's `-O`. A saved rule for one covers nothing.
- **The repeating quick action's Limited window lasts until you send the Assistant something.** It used to end with the turn's last hook; now it lasts until you press Enter in its tile or send it a prompt, and the repeat waits 30 seconds after you do.
- **In Full, the Assistant asks before a start that reaches FlightDirector's own data folder,** as in Limited, also for a worktree folder there, and before moving the worktree folder there.
- **In Full, the Assistant types only into a flight that is idle or done,** never one waiting on you, and never a command, as in Limited.
- **Restart to update is yours alone.** The Updates page is out of reach of the Assistant's window control, as Quit is, and each click of its double-click is checked. Quit and Update ask first when the daemon does not say whether flights are working.
- **The SessionStart hook reaches the daemon behind a proxy.** It went to `HTTP_PROXY` when one was set, so a launch's first prompt was never typed; flights now skip any proxy for 127.0.0.1.

## 1.15.2 (2026-12-11)

### Added

- **A reminder before a missed permission card closes.** When a flight's card is still unanswered two minutes before it times out, Houston raises one more toast, "api still needs you", while the app is not in front (#349).
- **Flights sharing a folder are warned when they edit the same file.** Two plain flights started in one checkout (no worktree) edit the same copy of each file; their rows now say "Also edited by ..." in amber, as mission members' do (#346).
- **Remove clean worktrees in one step.** Settings, Worktrees has **Remove clean worktrees (N)**: one question, then every launch worktree with no running flight and nothing uncommitted is deleted. The branches stay, and worktrees with changes keep their own Remove (#364).
- **Start a mission like a past one.** The mission view of one that is over, or from Mission history, has **Start a mission like this...**: Launch opens on Mission with its repo, goal, and options filled in, and nothing starts until you press Start (#362).
- **Queue a follow-up for a flight that is still working.** In the list view, tick **Send when it finishes** under the prompt box: a working flight gets the prompt when its turn ends, instead of being skipped. Its row says a prompt is queued, and the row menu can cancel it. A turn that ends on an API error drops it (#344).
- **Find in files.** A box under Go to file in the Files view searches the flight's files for text (in a git repo), lists the hits by file, and opens one in the editor at its line (#347).
- **File paths in a tile open in the editor.** A path Claude prints, such as `src/routes/login.ts:42`, is a link when it is one of the flight's files; a click opens it at that line (#345).
- **Send feedback from the app.** The command palette, Settings, and the guide's Support topic open a short form for a bug or an idea; **Open on GitHub** opens GitHub's new-issue page with it filled in, plus the app version and Windows build if you keep them, and you submit it there. The app posts nothing itself and adds no paths or names (#396).
- **Continue after a usage limit resets.** A flight stopped by the usage limit has **Continue at...** in its row menu, filled with the reset time when Claude Code gave one; at that time the app types "continue" into it, if it is still waiting. The command palette can do it for every flight the limit stopped (#363).

### Fixed

- **`Ctrl+V` and right-click paste in a tile.** Only `Ctrl+Shift+V` pasted text: `Ctrl+V` went to Claude Code, which on Windows pastes images with `Alt+V` instead, and right-click did nothing. Now `Ctrl+V` pastes the clipboard's text (with only an image on it, the key still goes to Claude), and right-click copies the selection or pastes, as in Windows Terminal.
- **The Assistant is told it can start a flight on a GitHub issue.** Its start_launch tool took an issue for each flight, but the tool's description never said so (#343).
- **The Launch dialog knows `C:\repo\.` is `C:\repo`.** A folder written with a `.` or `..` part was added as a second row, or offered again from Recent (#360).
- **A folder given in its short 8.3 form (`C:\Users\JANEDO~1\...`) matches git's paths.** Worktree checks could miss that a running flight used a worktree, and a mission's cleanup could remove nothing, when a folder reached the app in that form. Short names are now written out long where the daemon takes folders in; a junction is kept as it is (#337).
- **A mission's "Allow like this" edit rule no longer covers a nested `.git` folder.** It checked only the top folder, so an edit to a nested repo's or a submodule's `.git` (such as a hook script) inside the worktree was allowed without a card. Edit rules and the Files view's saves now use one check that refuses `.git` at any depth (#360).
- **A mission can take the name of one you abandoned.** Starting it in the same repo was refused as "already running" (#365).
- **Mission after loading a saved launch of flights opens a new mission.** It took that launch's name, so Save mission replaced the flights with a mission without asking, and Delete on either side removed a launch of the other kind (#381).
- **Approving a plan leaves a popped-out Director in its own window.** It was also put in a board tile, and the two windows fought over the terminal's size (#382).
- **A question left unanswered no longer comes back by itself with focus on Yes.** "Stop and close?" on a row that went working, Clear finished under an Undo line, and Stop in the selection bar could reappear minutes later and take the next Enter typed for Claude. A question that goes away unanswered now counts as No (#380).
- **Two flights no longer share one worktree.** Two launch rows whose names make the same folder (such as `api` and `api.`) started in the same worktree and branch and edited each other's files; the second is now refused and says why (#379).
- **A member re-planned while its worktree was made starts with its new task.** When the Director replaced the plan during the checkout and you approved it, the member started with the old plan's task and "You own" files (#373).
- **An old member no longer resumes into a new mission's worktree.** A resume offer left from a mission that landed could start its old session inside the member worktree of a new mission with the same name. Resume now refuses a member of a mission that is over, and a flight whose worktree another running flight is in (#371).
- **Landing and cleanup see every member, not only those with a row.** A member the Director left out with stop_member blocked the landing once its row was closed or the app restarted, and a member of a replaced plan whose row was closed was neither waited for nor cleaned up. Both now go by the mission's branches in git (#370).
- **Abandon waits while the Flight Director is landing.** An abandon that came in during a land call was accepted, and the base branch still moved forward moments later, leaving a mission both landed and abandoned. Abandon now says the Director is landing and to try again in a moment (#369).
- **Status dots show in Windows Contrast themes.** They were drawn with color alone and vanished there; each status is now its own shape in the theme's colors, with needs you as a square in the highlight color (#348).
- **A landing cut short can finish.** When the app stopped after the base had moved but before the mission was saved as landed, every later land was refused with "nothing that is not in main yet", and the mission could only be abandoned. A land with the crew's work already on the base now counts as landed, and cleanup runs (#374).
- **Landing gives a slow fast-forward five minutes, not 30 seconds.** Moving the base in your checkout of it was stopped after 30 seconds, which a large merge on a slow disk could pass, leaving `index.lock` and a half-updated folder. If git is still stopped part way, the Director is told so plainly, with what to check (#375).
- **A window that stops responding no longer grows the app's memory without limit.** The daemon queued the whole flight list for it on every change, which with many flights could run the background process out of memory and stop every flight. While a window is not reading, only the newest flight list, missions, and cards are kept for it, and sent when it catches up (#376).
- **Restart to update works on a slow connection, and says when it cannot save.** The installer download was cut at ten minutes, which a link under about 1.3 Mbit/s could never beat, and said GitHub could not be reached; it now stops only when nothing has arrived for a minute, and says the download stalled. A full drive made the download wait forever with no message; it now says the installer could not be saved (#378).
- **A flight named like `aux.js` or `nul.x` gets a worktree.** Windows treats those as device names whatever comes after the dot, so making the folder failed; it is now named `aux-flight.js` (#401).
- **Start again on an old sign-in no longer opens a second one.** While another sign-in to Claude Code runs, it says so instead, as the Sign in button does (#384).
- **Reopening Settings during an update download cannot start a second install.** Restart to update was offered again after the dialog was closed and reopened; a second one now says an update is already being installed (#383).
- **A flight you closed just before Restart to update stays closed.** Its close was still waiting on Undo, and the update quit without sending it, so the updated app offered it for resume; the update now sends those closes first, as Quit does (#350).

### Changed

- **The board keeps up with many flights.** The daemon sends the board one flight that changed instead of the whole list each time, at most once per moment however many change together, and checks each flight only when it has changed (#340).

## 1.15.1 (2026-12-10)

### Changed

- **Building from source needs Node 22.22.2, 24.15, or 26 and later**, and CI now runs `pnpm verify` on all three. The installed app is not affected: it runs on Electron's own Node (#388).

### Fixed

- **The Git panel lists the files of a merge commit.** Clicking a merge commit listed nothing; it now lists what the merge brought into the branch, compared with its first parent, as its file diffs already were (#372, thanks @ktwu1997).
- **The Assistant's asks and permission cards show once in the list view.** They were under its row in the flight list and again in the list view's Assistant panel; while the list view is open, only the panel has them, and the row still says it asks you.
- **FlightDirector.cmd starts again.** A parenthesis in its message for a missing pnpm stopped the launcher on every run with "then was unexpected at this time." The message now also says that Node 25 and later need `npm install -g corepack` before `corepack enable` (#368, thanks @Dani-Google).
- **A flight closed while the app was still finding its repo no longer leaves that repo watched** for the rest of the session (#385, thanks @ktwu1997).

## 1.15.0 (2026-12-10)

### Added

- **Detailed logging, for finding a bug from the log alone.** Turn it on in Settings, Logs (Info, Debug, or Trace; off by default). Every flight's status changes and what caused them, hooks, permission cards, the Assistant's and Directors' tool calls, requests, connections, resizes, and what the windows and the app's main process did are written one per line to a trace in the logs folder, and the last ten minutes go into Copy diagnostics. Tokens are never written, and what you type, prompts, and terminal output only as their length unless you turn on Include content. `pnpm logs` reads it as a timeline, filtered by flight, mission, or time. The Assistant cannot read the logs or change the setting (#406).

### Changed

- **The docs, the website, and the in-app guide describe the app as it is now.** The README and the website have a section for the Assistant and one for phone access, with new screenshots and a demo of each; every screenshot, GIF, and the trailer were taken again (#404, #405).
- The note for a missing GitHub CLI names everything that needs it: pull request info, the Issue picker in Launch, your repositories in Clone a repo, and the Assistant's issue tools (#352). The Settings button's tooltip names every page.

### Fixed

- **Settings, layouts, and window positions saved with a byte order mark are read again.** A file saved by Notepad or PowerShell with a UTF-8 byte order mark was set aside and reset to the defaults, and the windows reopened in their default places (#387, #408, thanks to @Dani-Google).

### Tests

- The clone's environment (only https and ssh, no prompts, no repo hooks) and the clone routes are now covered by tests, including a real git refusing a file:// URL (#342, #407, thanks to @Beehtrix).

## 1.14.0 (2026-12-10)

### Added

- **The Assistant can run your board on its own, at any scale.** A new quick action, **What's next?**, reads what changed since its last check (not every flight again), asks you about every flight that finished, failed, or sits idle, grouping flights that call for the same next step into one question with its recommendation first, and carries out your answers. Idle flights keep coming back until you decide, with **Leave it** and **Ask me later** among the choices.
- **Repeat a quick action.** **Repeat...** in the Assistant's quick actions runs one every 10 minutes to a day, for a repo you pick when it needs one. It only wakes the Assistant when something changed, never while the Assistant is busy, asking you, or being typed to, and its turns always act at Limited, even when Full is on. A usage limit pauses it; Stop and Resume are on the Assistant's panel, its tile, the list view, and your phone. After a restart it asks once before it starts again.
- **Quick actions in groups**, with new ones: Unstick flights, Wrap up finished work, Triage issues, Work the next issue, Work several issues at once, File issues for loose ends, Close fixed issues, Mission from open issues, Mission report, and Health check. Your own can go in any group.
- **Six more mission templates:** Triage issues, Fix open bugs, Security review, Performance pass, Dependency upgrades, and Refactor a module.
- The Assistant reads one issue in full, filters issues by label, pages through many flights, and sends one prompt to up to 50 flights at once (only those idle or done, even in Full). The Assistant never puts two flights on the same GitHub issue: a flight remembers its issue, also after a restart. It also never types into a flight while you are typing in it.

### Fixed

- **A save that fails part way no longer empties the file.** If saving from the Files view editor fails after the file was opened (a full disk, a network share that dropped), FlightDirector puts the file's previous contents back, and says so if it could not (#377, #403, thanks to @kartikbhai23).
- **A mission's log keeps its lines in order.** Lines written at the same moment, such as several members stopping at once, could land out of order in the log and on the board (#386, #397, thanks to @kartikbhai23).

## 1.13.1 (2026-12-09)

Phone access is now marked **usable but unstable**: it works, but it is new and awkward by touch.

### Fixed

- **A phone no longer garbles the desktop's terminals.** A flight has one terminal, and a phone showing it used to resize it to phone width, so the tile at the PC drew output wrapped for a phone, and stayed that way after the phone left. Now the PC's tile sets the size and a phone follows it (smaller type, scrolled sideways if need be); a phone sets the size only for a flight no tile at the PC shows.
- A phone opening a flight could give its terminal a size of a few columns for a moment, which scrambled what Claude had drawn. It now waits until its screen is laid out, and the daemon refuses such a size.
- A phone held every flight's terminal and marked finished flights as seen while it was on its Flights screen. It now holds a terminal only while its Terminal screen shows, and no flight takes a tile on a phone by itself.
- On a phone: a flight row's menu button always shows (it needed a mouse to appear), rows no longer drag under a scrolling finger, a tap on the terminal no longer raises the keyboard over it, the page stays above the keyboard while typing, Pop out, Show in tile, and Remove worktree are gone from the menu, and a dropped connection is made again when the page comes back.
- A phone that left while waiting for Allow at the PC could still be paired, leaving a phone in the list that nobody held. A busy Git panel could also run a phone into "Too many requests".

## 1.13.0 (2026-12-09)

### Added

- **Phone access.** Use FlightDirector from your phone over your own Tailscale network: watch and type into flights, answer permission cards, approve plans, start and stop flights, browse Files and Git, and talk to the Assistant from a box at the top of the first screen. Turn it on in Settings, Phone (it is off by default), let FlightDirector point Tailscale Serve at it or run the one command yourself, then scan the QR code with your phone and press Allow at the PC. Each phone has its own token, is tied to the tailnet login it paired under, and can be removed at once. Settings, the Assistant's level, and pairing stay at the PC, and nothing is reachable from the public internet. Tailscale must be installed on the PC and the phone (#275).

### Changed

- **The Assistant in the list view is half the window tall**, so a long reply is read without opening its tile, and the divider under it drags the whole block taller or shorter (double-click to reset). In 1.12.0 the divider sat under the reply only and was easy to miss.

## 1.12.0 (2026-12-09)

### Added

- **Drag to resize more of the app.** A divider under the sidebar's sections (Saved launches, Recent, Mission history) sets how much room they take from the flights. In the list view, one under the Assistant's reply sets its height, and in the Git panel, Changes and Commits each have one. Double-click a divider to reset it. The sizes are remembered.

### Changed

- **The Assistant's tab and its block in the list view match its panel**: its name set like the wordmark, and in Full an amber line across the top of the tab, an amber mark, and a solid amber Full tag.

## 1.11.0 (2026-12-09)

### Added

- **Claude in Chrome for flights.** Tick **Claude in Chrome** in the Launch dialog and every flight of that launch may use your own Chrome through the Claude in Chrome extension, with your sign-ins (`claude --chrome`). Saved launches and resumed flights keep it, and such a flight's row says Chrome. Chrome and the extension must be installed and signed in. Not for missions yet.
- **The Assistant can use Claude in Chrome too**, once you turn on **Let it use Claude in Chrome** in Settings, Assistant (off by default; it applies the next time the Assistant starts). When the Assistant wants to start a flight with Claude in Chrome, it asks you first on a card, unless its level is Full.

## 1.10.3 (2026-12-09)

### Changed

- **The Assistant's row is a panel of its own** above the flight list, so it no longer looks like one more flight: its name is set like the wordmark, its status sits under it, and Pop out and Stop are icon buttons. While its level is Full, the panel has an amber rim and a strip across the top that says so. This also fixes the Full mark sitting under the Pop out button in a narrow list.
- **The Assistant asks its questions as questions.** What needs me? still reports first, then asks each decision it can carry out for you with Claude Code's own question prompt, with the answer it recommends first, and acts on what you pick. It does the same whenever it needs a decision, so there is no more typing "1. Yes 2. Yes".

## 1.10.2 (2026-12-09)

### Fixed

- **Update ready** at the foot of the flight list opens Settings on Updates, where the restart is, not on its first page (part of #383).

### Changed

- The top of the flight list is tidier: the mark and Launch share a left edge, Launch and Mission are the same width around + Flight, and the collapse button sits at the end of the wordmark's line.

## 1.10.1 (2026-12-09)

### Added

- **The Assistant in the list view.** It sits above the table with its status and its whole last reply, a box to ask it something without leaving the list, its quick actions, and what it asks of you. The table's ticks and prompt stay for your own flights (#391).
- **More the Assistant can do.** It can start an exited flight again, resume a flight from the last run, rename a flight, ask a Director to change its plan, find which flight printed something, and read a mission's log. It can unmute a flight in either level; muting, which hides a flight's alerts from you, needs Full (#391).
- The Assistant can clone a repository and send a stuck flight's first prompt, each after you allow it on a card, and its tile can be popped out into its own window from its row, the list view, or the palette (#391).

## 1.10.0 (2026-12-09)

The Assistant: an agent built into FlightDirector that you talk to, and that runs the app for you within limits you can see.

### Added

- **The Assistant.** One more Claude Code session, pinned at the top of the flight list and on by default, that you can ask about everything running in FlightDirector: what needs you, what each flight did, how a mission is going, which issues a repo has open. It starts with the app, keeps its conversation from one run to the next, and uses no tokens while it waits. `Ctrl+Alt+F11` goes to it from any app. A finished reply raises no toast, and it is left out of Clear finished, Clear exited, the selection bar, and the list view. With the flight list collapsed, its dot is first on the rail. Turn it off in Settings, Assistant (#392, part of #391).
- **The Assistant acts for you, within limits.** It can start launches and missions, type a prompt into a flight that is idle or done, and stop a flight. A start with a looser permission mode than yours, in a whole drive, or in your home folder, and every close of a flight or removal of a worktree, comes to you first as a **The Assistant asks** card under its row, with what and why. It never types into a flight that is waiting on you, never a command, and cannot answer a permission or approve a plan. Everything it does is kept in a log on your machine (#393).
- **Full: let the Assistant act as you.** An opt-in level in Settings, Assistant, behind a warning you must tick. In Full the Assistant answers permission cards (never its own), approves mission plans, asks a Director to land, abandons missions, closes flights, removes worktrees, and changes settings without asking. This is dangerous: anything it reads could steer it, with your authority in every repo the app reaches. It can never turn Full on itself or change its own settings or the hotkeys; its row says **Full** while it is on, each time the app starts it is back in Limited until you click **Keep Full** on the board, and everything it does is in the Assistant log, which Settings now shows. Flights it starts say "by Assistant" on their row (#394).
- **The Assistant can see and use the window.** It can look at FlightDirector's own window in either level (a screenshot and a list of the controls). In Full it can also click, type, press a small set of keys, and scroll there, as you would, never anywhere else on the desktop. Its own row, tile, cards, and settings, the Hotkeys page, and the warning before Full refuse it, and no app hotkey can be pressed. A banner says "The Assistant is using the app" with **Stop**, and your own mouse or keyboard stops it at once (#395).
- **Quick actions for the Assistant.** One click above its terminal, or "Assistant: ..." in the command palette, sends it a saved prompt: What needs me?, Summarize today, Tidy up finished flights, and more. Add your own and hide the built-in ones in Settings, Assistant, where its own permission mode and model are too (#393).

### Changed

- **Releases are built with a read-only token.** The Release workflow builds and tests the installer in a job that cannot write to the repository, then attests and publishes it in a second job that installs nothing (#366, thanks to @Slayerp1).
- The advisory check before each release accepts a known advisory only on the dependency path it was checked on, so the same advisory anywhere else stops the release (#367, thanks to @Slayerp1).

## 1.9.0 (2026-12-08)

FlightDirector is public: source, issues, and releases are open to everyone, and there is a website at https://tmhsdigital.github.io/FlightDirector/.

### Changed

- **Updates no longer need the GitHub CLI.** The repository is public, so the installed app reads releases and downloads its installer over plain HTTPS from GitHub, with no account or sign-in. Every check stays: one installer in a new private folder, its size and SHA-512 matching the release's `update.json`, and redirects followed only to GitHub's own hosts (#13).

## 1.8.0 (2026-12-07)

### Added

- **Start a flight from a GitHub issue**: a launch row on a repo with open issues has an **Issue** picker. The issue you pick becomes that flight's first prompt, and its worktree branch is `issue-<number>`. It reads the list with the GitHub CLI and is hidden without it (#332).

## 1.7.9 (2026-12-07)

### Added

- **Sign in to Claude Code** from the app: a quiet line at the foot of the flight list says how long Claude Code's sign-in is good for, turns amber within a day of its end and red once a sign-in is needed, and opens Claude Code's own sign-in (`claude auth login`) in a tile when clicked. The same action is in Settings, Claude Code, on the empty board when Claude Code is not signed in, and on the row of a flight whose turn failed because it was not. Houston toasts once when the sign-in is about to end, and once when it has ended while flights run. **Copy diagnostics** says whether Claude Code is signed in, never the account. FlightDirector never reads or keeps a token.

### Changed

- With many flights, the board does less work on each status change: only the rows whose flight changed are drawn again, and the side panel and the Layout control no longer redraw for other flights' changes.

### Fixed

- **Restart to update** always installs the release its own check found. Before, the hourly check finishing at the same moment could change which release was downloaded.

## 1.7.8 (2026-12-07)

### Added

- Comment on lines in a **Review** tab: select lines on the changed side, add a comment, and **Send review** types all of them into the flight as one follow-up prompt, each with its file, lines, and the lines quoted.
- Search every flight's terminal at once: type `?` and some text in the switcher (`Ctrl+Alt+K`) to list the flights that show it; picking a line opens that flight with Find on the text.
- Dropping files from Explorer on a tile types their paths into the flight, quoted when they have spaces, as Windows Terminal does.
- **VS Code** in a flight's menu in the list view opens its folder in VS Code, when VS Code is installed.
- A turn that ends on an API error (a usage limit, billing, an outage) no longer looks like a normal finish: the flight's row and the list view say why in amber (often with when a limit resets), a toast says so even with finished-run toasts off, and a mission member's Director is told.

### Changed

- The mission view puts a plan waiting for you, and permission cards, above the mission's own controls; **Abandon mission...** comes after them, quieter.
- In a narrow mission view, each log line puts its time and kind on one small line and the message the full width under it. Times leave out seconds; the full time is in the tooltip.
- The Launch dialog says what to do when no folder is added yet, its disabled **Launch** says why, and the second folder button is **Add extra folders...**.
- Settings' **Hotkeys** page lists every hotkey with **Change**, instead of a button that opened a second dialog. **Change hotkeys** in the switcher opens Settings on that page.
- Settings and the guide fit their pages instead of always opening 700 px tall, and the board is blurred behind every dialog.
- Electron 45.6.1, with Chromium 156.0.8078.129 and its security fixes.
- **Allow like this** is no longer offered for a runtime running a script (`node build.js`, `python -m pytest`, `bun run`, `deno run`) or for `pipx run`, `uv run`, `uv tool`, and `go run`, since one click would have allowed any code for the rest of the mission. For `bunx`, `uvx`, and `pnpx`, as for `npx`, the rule names the package.

### Fixed

- **Review**'s **Open all** opens 20 files at a time (**Open next 20** for the rest), an open diff is read again only while it is on screen, and a branch's diffs only when it has a new commit, so reviewing a large change while its flight works no longer runs hundreds of git processes on every change.
- A narrow tile shows the start of its flight's name instead of hiding its only tab behind the overflow chevron; the chevron shows only when a tile has more tabs than fit, and the status in words gives way in a very narrow tile.
- Changes in folders a repo's `.gitignore` names (caches, temp and log folders), and in AppData when the home folder is a repo, no longer make the Git and Files views refresh every two seconds.
- The Files view starts far fewer git processes while a flight works: what is ignored is asked again only when a folder's entries or an ignore file change.
- A flight update that changes nothing no longer makes the board redraw.
- The daemon no longer rebuilds and compares every kept mission on each tool call of any flight: only when a mission flight's status, name, or state changes.
- A mission view with a long log no longer stalls the whole board on every flight update: the log is drawn again only when it changes, and much faster.
- The check after each mission member's turn for files another member owns no longer walks every file of a new untracked folder, which in a large one could take until the check timed out; a new folder that holds or sits in another member's files is reported as one entry.
- **Clear exited** and **Clear finished** sit under the flight list, outside the part that scrolls, so they are no longer cut in half at its end; the Undo line after a Close shows in their place instead of over them.
- Recent folder names use the whole row: **Launch...** and **Remove** show over the end of the name on hover or focus, instead of keeping their space while hidden.
- The status dot of an exited flight is a ring with a slash through it, easy to see in the collapsed flight list and different in shape from idle's ring, instead of a dot barely darker than the background.
- A permission card shows hidden characters in a command or its description (bidi overrides, zero-width characters, control characters) by their code, such as `[U+202E]`, so a command can never read as a different one.
- Pasting into a tile drops escape and other control characters, so hidden text copied from a page cannot end the paste early and type keys into Claude (such as Enter or Shift+Tab).
- A clean, smudge, or process filter set in a repo's own git config no longer runs when FlightDirector reads the repo or adds a worktree, as its fsmonitor command and hooks already did not.
- A mission member whose worktree was still being made when the mission was abandoned or landed, or its plan replaced, is no longer started afterwards; its new worktree is removed.
- A setting that could not be saved now says so in Settings (or the Hotkeys dialog, or the template editor) and goes back to what was saved, instead of looking applied and being lost on restart. A template whose goal is over 8000 characters is refused when saved. A layout that could not be saved shows a notice on the board.
- Pressing Ctrl+S twice quickly in the file editor no longer shows a false "changed on disk" conflict: the second save waits for the first.
- Two missions started at the same moment with the same name no longer share branches and a worktree.
- The Files view of a flight whose worktree was removed now says so, instead of erroring or listing and saving into a later launch's worktree at the same path.
- Quitting while a flight is exiting no longer leaves other flights running or loses the last saves of layouts, settings, and missions.
- The clone form no longer fills in `C:` as the folder when the newest recent folder sits at the top of a drive; it fills in the drive root, `C:\`.
- A mission member that the Director merged by a fast-forward now shows as merged.
- A Flight Director's commits made through PowerShell show in the mission log as they are made, not only when its turn ends.
- A double click on **Clone**, or a second clone into the same folder, can no longer make the failed one delete the folder the first is cloning into.

## 1.7.7 (2026-12-06)

### Added

- **Settings, About**: what the licence allows, buttons that open the licence and the third-party notices from the install folder, and links to the changelog, support, security reporting, and donations (GitHub Sponsors, Buy Me a Coffee).

### Changed

- FlightDirector has a licence: it is source-available under the PolyForm Strict License 1.0.0, with added permissions to use it as a tool for any work, commercial included, and to change it for contributions (`LICENSE.md`). Building on it, incorporating it into a product, or sharing builds is not allowed. The install folder now carries `LICENSE.md` and `THIRD-PARTY-NOTICES.txt`, the licences of the software it ships with.
- Each GitHub release says how to get past the SmartScreen warning, since the installer is not code-signed.

### Fixed

- The installer no longer carries leftover compiled files of code that was removed.

## 1.7.6 (2026-12-06)

### Changed

- The sidebar's **+ Flight** button now sits between **Launch** and **Mission**.

## 1.7.5 (2026-12-06)

### Added

- **Clone a repo...** in the Launch dialog clones a repository into a new folder and adds it, ready to launch. Paste an https or ssh URL, or pick one of your GitHub repositories when `gh` is signed in. Progress shows as it runs, Stop removes the partial folder, and the clone is added to Recent.

### Changed

- A mission member is told that its worktree is a fresh checkout with nothing installed, and to install the repo's dependencies first when the repo needs them, even if the Director's task forgot to say so.

## 1.7.4 (2026-12-06)

### Changed

- In the sidebar head, **+ Flight** is the icon alone (a screen with a plus), a square beside Launch and Mission; hover it for its name. The empty board keeps the icon with the word Flight.

## 1.7.3 (2026-12-06)

### Changed

- Settings and the guide are paged: pick a page from the list down the left, and only that page shows, so there is little to scroll. Up and Down move through the list.
- **+ Flight** has its own look: a small screen from the FlightDirector mark with a plus, then the word Flight.

## 1.7.2 (2026-12-06)

### Changed

- Buttons look the same everywhere: one height (a smaller one in rows and toolbars), one corner radius, full-strength labels, and a clear hover, pressed, and focus state. **+ Flight** is the primary action in the sidebar head.
- Flights to resume after a restart show as a card with each flight's Resume and Dismiss beside its name, and the empty board below no longer says there are no flights.

## 1.7.1 (2026-12-06)

### Changed

- The installed app now updates from GitHub Releases instead of a builds folder. It reads them with the GitHub CLI and your own sign-in (`gh auth login`), looks at start, every hour, and on **Check now**, and downloads the installer into a private folder in temp, where its size and SHA-512 are checked against the release's `update.json` before it runs. The builds folder setting, and the checks of who can change that folder, are gone. Releases are published with `pnpm publish-release`, which attaches the installer and `update.json`.

## 1.7.0 (2026-12-06)

### Added

- **Review all** in the Git view opens every diff of a flight's changes, or of its whole branch, in one tab to read top to bottom, with an index of the files to jump between.
- With **Worktree** ticked in the Launch dialog, **Branch** and **From** suggest the repo's branches as you type.
- The switcher (`Ctrl+Alt+K`) is also a command palette: type `>` to list the app's actions with their hotkeys, and every flight's own actions ("Stop: api", "Show in tile: docs"), and Enter runs one.
- **Show in tile...** in a flight's menu puts it in a tile without dragging: the board numbers its tiles, and a click or the tile's number key puts the flight there, in place of what that tile showed.
- A **Mission** button beside **Launch**, and `Ctrl+Shift+M`, open the Launch dialog on Mission. The empty board now offers + Flight, Launch, and Mission as buttons, each with a line on what it does.
- When a permission card times out (after about 10 minutes) while its flight still needs you, Waiting on you now says so, with **Go to tile**, instead of the card just disappearing.
- Clearing finished flights is one step. A flight whose run is done or idle has **Stop and close** in its menu (and `Delete` on its row), the selection bar has **Stop and close**, and **Clear finished** at the foot of the list stops and closes every such flight in no mission. Each asks once and offers one Undo.

### Changed

- The Flight Director is easy to spot: its row and its tab carry a small wall-of-screens mark in place of the word Director, so its name fits, and its tile has a white line across the top of its header.
- Settings opens on the everyday options (notifications, font size, hotkeys), with a row of section links that stays at the top; Updates and Logs come last.
- In the Launch dialog the saved-launch picker is labelled **Saved launches** (on Mission, **Saved missions**, listing only missions), and each folder row has a **Remove** button in place of a small x.
- The side panel stays out of the way while there is no flight, instead of showing an empty Files or Git view beside the empty board. It comes back as you left it once a flight starts.
- A flight tile's X now says what it does: it hides the flight from the board, and the flight keeps running in the list.
- The switcher shows the end of each flight's folder (and its worktree branch) instead of the whole path cut off at the end, so the repo name is always visible. The full path is in the tooltip.
- List view rows are one line again: the flight's name opens it, Stop (or Resume) stays as a button, and every other action, Folder and Copy path included, is in the "more" menu beside it.
- The mission view opens in its own column at the right of the tiles, and a layout change keeps it there, instead of as a tab over the Flight Director's terminal.
- A mission's plan is reviewed in the mission view, which opens by itself when the plan is ready, without taking the keyboard from the tile you are in. The sidebar shows a short "Plan ready" line with **Review plan** in place of the whole plan.
- The side panel says clearly whose files and git it shows: the flight's color, status, and name, with its branch. Pick any flight there, or **Pin** the one it shows, to keep the panel on it while you work in another.

### Fixed

- Choosing a layout (1, 2, 4, or 8, by button or hotkey) while the list view shows now leaves the list view and shows the tiles. The Layout control also marks the layout the board is in.
- A file or diff you open no longer becomes another tab on a flight's tile, where it hid the terminal and its own tab could be out of sight. File and diff tabs now share a tile of their own, opened beside the active tile the first time.
- In a short window the flight list keeps room for about four flights: Saved launches, Recent, and Mission history shrink and scroll first, and the Waiting on you cards scroll within at most 30% of the sidebar.

## 1.6.1 (2026-12-03)

### Changed

- FlightDirector refuses `--permission-mode bypassPermissions` (and `dontAsk`) from any source, not only in its dialogs, so no flight or mission crew starts with prompts switched off. A hand-edited saved launch that names one of them is left out when the app reads it.
- A mission member can no longer edit files outside its own worktree in your checkout of the repo, another member's worktree, or the Flight Director's. The edit is refused with a reason the member reads, logged, and noted to the Director.
- The log of a mission old enough to drop out of mission history (beyond the newest 100 that ended) is now deleted with it, so the `missions` folder no longer grows without bound.

## 1.6.0 (2026-12-03)

### Added

- A mission member that changes a file another member owns with a shell command (`sed -i`, a redirect) no longer goes unnoticed. After each member's turn FlightDirector reads what changed in its worktree, and each such file is noted to the Flight Director and written in the mission log, once.
- **Copy diagnostics** in Settings puts a short report for a bug report on the clipboard: the app's version, the Windows build, which of `claude`, Git, `curl`, and `gh` were found (with the versions of Git and `gh`), hooks, how many flights and missions there are by status, and the daemon's last errors. Folder paths, the names of repos, branches, flights, and missions, your user name, and anything shaped like a token are replaced by placeholders such as `<path>`, so it can be pasted into a public issue as it is.
- FlightDirector now looks for `claude`, Git, `curl`, and `gh` once when it starts, and the empty board says which are missing and what needs each (`gh` is optional: only pull request info in the Git view uses it). When only `curl` is missing, a flight says so at once and a launch's first prompt offers **Send first prompt** right away, without the 20 second wait.
- Dragging a flight from the list is clearer, and the list can be put in your own order. A grip shows on the row you point at, the drag carries the flight's status dot and name, and every tile is outlined as a place to drop it. With the list sorted by start, drop a flight on another row to move it there (a line shows where it would land), or press `Alt+Up` or `Alt+Down` on its row. The order is remembered. A mission's flights stay together under its heading.
- The flight list can be resized: drag its right edge, or focus the edge and use the arrow keys (Shift for bigger steps, Home and End). The width is remembered.
- `Ctrl+Alt+S`, or the button beside **Launch**, collapses the flight list to a narrow rail of status dots, one per flight, with the flights that need you first. Click a dot to go to that flight. The hotkey can be changed in the Hotkeys dialog.
- A mission in the flight list collapses to one line with the arrow on its heading: its name, its phase, and how many of its flights need you, in red while any does. A landed or abandoned mission collapses by itself, and what you chose for each mission is remembered.
- **Close mission** on a landed or abandoned mission's heading removes its exited flights from the list in one click. The mission's log stays.
- The list view has an **Activity** column: while a flight's turn runs, the tool Claude last started, which turn it is, and how long it has run; between turns, how many turns the flight has had.
- An empty tile lists the flights that are in no tile, most urgent first. Click one to show it there.
- **Mission history** in the sidebar lists past missions, newest first: those that landed or were abandoned, and those whose flights you have closed, which nothing led to before. Click one to open its mission view, read-only once its flights are closed: the goal, how it ended, the crew, and the log. It goes back as far as FlightDirector keeps missions (the newest 100 that ended).
- The log in the mission view can show one kind of line (permissions, refused edits, the branch's commits, and so on) from the list in its heading, and a line from another day shows its date.
- Several flights can be selected in the flight list and acted on together. `Ctrl+click` a row (or press Space on it) to select it, and `Shift+click` to select every row from the last one to it. A bar at the foot of the list then offers **Stop**, **Close**, **Mute**, **Show**, and **Prompt**, each with the number of selected flights it applies to ("Stop 3"). Stop asks once for all of them, Close has one Undo, Show lays the board out with the selected flights, and Prompt types one prompt into those that are idle or done. Esc clears the selection, and a flight that a filter or a collapsed group hides is deselected.
- The flight list works by keyboard. `Ctrl+Alt+J` moves focus to it (the hotkey can be changed in the Hotkeys dialog). Up and Down move between rows, Home and End go to the ends, Enter shows the flight, and Left and Right collapse and expand a mission or the Ended group. On the focused row `F2` renames, `Delete` closes a flight that has ended, and the Menu key opens its menu. The list is now one tab stop instead of one per row and button, and a screen reader hears each row's position, name, and status.
- The flight list can be sorted by status, with the flights that need you first, then done, working, and idle (the sort is in the list's heading and is remembered). The count in the heading is now a chip per status ("2 need you", "3 working"): click one to show only those flights. The magnifier, or `/`, opens a box that filters by name, folder, or branch. Ended flights gather under an **Ended** group that collapses. A mission's flights stay together under its heading. No row moves while the pointer is over the list, so a click never lands on a flight that just changed places.
- Permission cards for every flight, not only a mission's. When a flight that is in no mission asks for a permission, a card under **Waiting on you** at the top of the flight list shows the whole command with **Allow** and **Deny** (with an optional reason), so the prompts of every flight are answered in one place. Click the flight's name on the card to go to its tile, where Claude's own prompt stays and still works; the card goes when the tile answers, the turn ends, or the flight exits. With the flight list collapsed to its rail, a red count says how many wait. Each answer is for that one call: there is no **Allow like this** outside a mission, and nothing is remembered. Only you can answer.
- For working on FlightDirector itself: `pnpm demo` starts an isolated copy of the built app with demo repos in a temp folder and a stand-in for `claude`, `pnpm demo:drive` runs a scripted tour of it for recordings, and `pnpm e2e` is a smoke test of the whole app (two flights must reach done, one through needs-you). None of them touch your own data or a running app, and none are in the installer. See `docs/SPEC.md`, Demo harness.
- The mission view's crew shows a member as **setting up** while it is in a turn and has not edited a file yet. A member's worktree is a fresh checkout with nothing installed, so its first minutes are often an install; that no longer looks like a stall. It ends at the member's first edit (or once a commit of its own is merged or would conflict). The Director's `crew_status` says the same, and there a first commit ends it too.
- Support happens on GitHub, and the app now says so. `SUPPORT.md` tells where to ask (Discussions for questions, Issues for bugs and requests), that support is best effort, and what a bug report needs. New issue forms for a bug report and a feature request ask for it: the version, the Windows build, `claude --version`, the steps, and the report from **Copy diagnostics** instead of raw logs. **Support page** in Settings and a new Support topic in the guide open it.

### Changed

- The README's mission screenshots (the plan card, a permission card, and the mission view) are retaken in the current flight list, and `pnpm demo:shots` retakes them from the demo harness after a UI change.
- Stop, Remove worktree, and Abandon mission no longer open a dialog that blocks the whole app. The row asks in place ("Stop? Yes No"), from its button, its menu, or the list view; Esc or a few seconds with no answer is No. Closing a flight (and **Clear exited** and **Close mission**) does not ask: the flights leave the list, and a line at its foot offers **Undo** for a few seconds, also with `Ctrl+Z` in the list. A dialog still asks before uncommitted changes in a worktree or unsaved edits in a file tab are lost. What an action could not do is said at the foot of the list, not in an alert.
- A flight's row in the flight list says more at a glance: how long the flight has been in its status ("working 4m", "needs you 12m"), the start of what it asks when it needs you or of Claude's last message once a run has finished, and its worktree's branch, dimmed. The words "shown", "in a tab", and "hidden" are now a small icon whose tooltip says where the flight is. A row keeps its two lines at any width: what does not fit is cut with an ellipsis.
- **+ Flight** and **Launch** stay at the top of the sidebar and the Layout, Panel, saved layouts, and Settings controls stay at its foot; only the part between them scrolls, with a thin shadow at an edge while there is more past it. Saved launches now collapses to its heading like Recent does, and stays that way.
- A flight's actions are in a menu: right-click its row in the flight list, press the Menu key or `Shift+F10` on it, or use the button at the row's right edge. The actions that end or remove something come last. Only **Stop** (or **Resume** or **Start again** on an exited flight) is still a button on the row, at its right edge, so pointing at a row no longer covers it. A mission's heading has a menu too: open the mission view, collapse it, abandon it, or close it once it is over.
- **Allow like this** on a mission's permission card is narrower and lasts through a restart. For `Edit`, `Write`, and the other edit tools it now covers only files inside the worktree of the flight that asks (it used to cover every edit anywhere); an edit outside it always asks. It is no longer offered for code handed to a runtime on the command line (`node -e`, `python -c`, `perl -e`, and the like), and an earlier answer for `node` or `python` does not cover such a command. Your answers are kept with the mission, so restarting FlightDirector in the middle of a mission does not ask again, and they end when the mission lands or is abandoned.
- The app's windows now get only the browser permissions they use, the clipboard for copy and paste. Anything else a page could ask for (camera, microphone, location, notifications, and the rest) is refused.
- **Restart to update** also checks the folders above the builds folder, up to the drive. If other users of the PC can rename or replace one of them, the update is refused and the message names that folder. This can refuse a builds folder that worked before, such as `release\dist` in a repo on a second drive: make the named folder private (the command is in the README), or keep builds in a folder inside your user folder. `pnpm package` says so when it applies.

### Fixed

- Starting, resuming, or starting again a flight in a folder that is slow to answer (a network path that has gone away) no longer holds up every other flight while FlightDirector waits for it. The folder is checked in the background for up to 3 seconds, and one that has not answered by then is treated as not there.
- A permission request that arrives from a mission flight after it has exited no longer raises a card.
- Settings scrolls when it is taller than the window, and its heading with **Close** stays in view. Its lower sections (Logs, Hotkeys) could not be reached in a window of ordinary height.
- A mission view stays open when the layout changes: clicking a layout, a layout hotkey, approving a plan (which lays the board out for the crew), starting a saved launch, or **Show** on selected flights used to drop its tab.
- Closing a pop-out window brings the flight back to the tile it left, also when that tile holds a diff or file tab. Popping a flight out used to remove its tile, so on a full board the flight came back hidden in the list.
- A mission's heading in the flight list shows its name and phase at the default width. **Close mission** now shows while you point at the heading or it has focus, instead of taking the room all the time; the heading's menu has it too.
- In the mission view, a member whose flight you closed reads "closed" instead of "not started".
- Closing the flights of a mission that landed or was abandoned no longer says their worktrees stay: the mission's cleanup removes them.
- `Esc` closes the flight switcher after a click inside it, not only while the caret is in its box.
- **Allow like this** is no longer offered for a command whose program is in quotes, or is `git`, `npm`, and the like reached through a folder (`C:\tools\git.exe push`). The rule it made named no subcommand, so it covered every one. A saved rule of that kind is dropped when the mission is read back.
- An edit through a junction or link in a mission member's worktree is judged by where it really leads. One that leads out of the worktree is no longer covered by an **Allow like this** rule for edits, and file ownership and the touched list name the real file.
- **Restart to update** accepts a builds folder under `Program Files`, which it refused because TrustedInstaller can change it. It also checks who can change the builds folder before it reads `update.json` to install, not only after.
- The Git view of a flight whose worktree was removed says so, instead of showing a repo the worktree's folder sits in (such as a home folder that is a repo) when the folder was left behind.
- **Remove worktree** is no longer offered on a flight whose worktree is already removed, and the title of **Clear exited** says how many worktrees stay, leaving out those a landed or abandoned mission removes.
- In a short window the flights keep room in the sidebar: Saved launches, Recent, and Mission history scroll by themselves and take at most a third of it, and the flights scroll below them. In a very short window the whole sidebar scrolls, so its foot can always be reached.
- The list view no longer scrolls sideways when it is narrow (a small window, or the side panel open): Folder and Since are left out and a row's buttons wrap.
- Sorted by status, a mission waiting for you to approve its plan comes first with the flights that need you, instead of ranking by its Director.
- A flight that resumes or starts again keeps the place it was dragged to in the flight list, and the collapsed rail follows the dragged order.
- A flight closed just before **Quit** (from the tray too) is closed, not offered for resume next time: the close waiting on Undo is sent once Quit is confirmed. Cancelling the Quit hotkey's question no longer sends it early.
- A mission with more than 100 permission requests waiting at once no longer makes every mission disappear from the board. The oldest 100 show; the rest can still be answered in their tiles.

## 1.5.3 (2026-12-02)

### Changed

- A mission's Flight Director asks you with Claude Code's question prompt: each question comes with options (its recommendation first), and you pick one or type your own answer. It used to end a turn with numbered questions in plain text, which looked like a finished flight. Now its flight shows needs-you and Houston is raised until you answer in its tile.
- The Flight Director's brief says that a member's worktree is a fresh checkout with nothing installed, so it names the install command in each member's task instead of leaving members to find out from a failing test run.

### Fixed

- A landed mission's Flight Director can be resumed after a restart. Quitting (or restarting to update) while it was still running used to remove its worktree at the next start and then offer a Resume that failed with "cwd is not a directory". Its worktree and branch now stay while it waits in the resume banner, and go once it has ended or you dismiss it.
- A flight in the resume banner whose folder no longer exists says "folder is gone" and can only be dismissed. "Resume all" skips it.
- A member's note is typed to the Flight Director on one line, and only the first line of anything FlightDirector types to it starts with `[FlightDirector]`. A note could carry a line that read like one from the app. The Director's brief now says what follows `left a note:` is the member's own words.
- The "Open issues" template names `gh issue view <number> --json title,body,comments` for reading an issue. Plain `gh issue view` fails on an older GitHub CLI, and every member of a mission ran into it.
- After landing, the Flight Director's brief and the answer of its `land` tool say the same thing. One said to offer follow-up work and the other said to change no files. Now both say: start nothing on its own, do the follow-up you ask for in your own message (a push included), and make such changes on the base where it is checked out, not in its landed worktree.
- A mission whose Flight Director fails to start no longer leaves its landing branch behind, so starting it again keeps its name instead of becoming "Name 2".
- Tiles no longer go blank for a moment when you leave the list view or change the layout. The list view now only covers the tiles, which keep their screens, and a tile that is rebuilt by a layout change shows what it last drew until its live screen is ready.

## 1.5.2 (2026-12-02)

### Fixed

- A flight that FlightDirector stopped could exit with no exit code on Windows, which froze the board's flight list until that flight was closed. Such a flight now exits with code 0 (1 if it was not stopped), one unreadable flight no longer costs the board the whole list, and the board shows a notice if it ever has to drop a flight list.
- A member's note now reaches the Flight Director: it is typed to the Director in full, `crew_status` lists the notes posted since its last call, and a member that was refused an edit is told when the Director opens the file to it.
- The Flight Director gets up to 4000 characters of a member's turn report instead of 300, is told how much is missing when it is cut, and can read the whole of it with the new `member_report` tool.
- `send_member` to a member that is working is no longer refused. The text is held and typed when the member's turn ends.
- A mission named from its goal keeps "repo's" as one word, takes the goal's first clause when it is short enough, and never ends on a word like "this" or "the".
- The "Open issues" template asks the Flight Director to name the fixed issues after landing and to close them once you say yes. Every Flight Director now ends a mission by listing what is left for you and offering to do what it can.
- Every line in `daemon.log` starts with its time, and a line about a flight that failed the board schema names the flight as well as its id.
- A mission tab restored at start no longer flashes "no longer known" before the daemon has sent its missions.
- Saving a layout under a name that differs only in case from a saved one replaces it instead of adding a second.
- The daemon refuses a flight or mission whose folder is not an absolute path, a flight id with anything but plain characters, and an owned path of `.` that names nothing.

## 1.5.1 (2026-12-02)

### Fixed

Flights and the daemon:

- **needs-you stays red while any call still waits on its prompt.** With parallel tool calls or subagents, one call finishing used to clear it while another was still waiting. Every flight now reports its permission prompts, and a permission answered in the app clears its own call.
- An uncaught exception in the daemon no longer ends the daemon and every flight. It is logged, the daemon carries on, and the board shows a notice.
- A hook that arrives after a flight exited changes nothing, and stopping a flight whose kill fails no longer makes a later crash look like a clean exit.
- A window that stops reading no longer makes the daemon queue terminal output without limit: output for it is skipped past 4 MB and it gets a fresh snapshot once it catches up.
- A hook post over 16 MB still applies its status change, so a very large Stop still makes the flight done.
- Saved files are flushed to disk before they replace the old copy.
- A `claude.cmd` install is refused with a clear error when the flight's folder is a network (UNC) path, where it cannot start.
- A commit in a linked worktree refreshes the Git panel at once.
- `settings.json` keeps its valid settings when one value is invalid, instead of resetting them all.
- Hotkey bindings are checked by the daemon the way the Settings dialog checks them.

Missions:

- Landing is refused while a checkout of the base is in the middle of a rebase or a bisect.
- A member you stopped yourself no longer has its unmerged work left out of a landing without a word. Only a member the Director stopped is left out.
- Merged mission branches are deleted after landing when the base is checked out nowhere.

The board:

- The board shows a notice when its connection to the daemon drops.
- Esc in Launch asks before discarding a typed goal or prompt, and in-app hotkeys stand down while a dialog is open.
- Settings and layouts are saved in order, so an older save never lands after a newer one.
- A diff or a commit's file list that fails to load says so and offers **Try again**.
- The Files view shows only the latest listing of a folder, a saved side panel width is fitted to a narrower window, and deleting a saved layout asks first.
- A mission's live log keeps at most 2000 lines.

The desktop shell:

- A daemon that does not start within 20 seconds is stopped, and the error shows the end of its log.
- The board reloads if its renderer process crashes, and a pop-out that crashes is closed.
- Installer copies left in temp by earlier updates are removed at start.
- At most 12 pop-out windows.
- Quit and Update from the tray show the board before asking.
- `pnpm update-app` refuses to release from a branch other than `main`.

### Changed

- The daemon's `handleHttp` is split into named handlers behind a route table. No change in behaviour.
- The spec no longer cites private issue numbers, and its Security section says that a repo's own clean and smudge filters can still run under the daemon's git.

## 1.5.0 (2026-12-02)

### New

- **Goal templates for missions.** A row of chips above the goal in the Mission form fills it in one click: Full audit, Open issues, New feature, More tests, Before going public, and Docs come with the app, and **Save as template** keeps any goal you write. Edit, delete, or hide templates in Settings, Missions.
- **Before going public**, one of those templates: a scan of every file and the whole git history for secrets, local paths, personal details, and private addresses. It fixes what is safe in the current files, never repeats a secret's value, never rewrites history, and ends with a report of what only you can decide.
- **A new mission remembers the repo.** Its Advanced settings start from what your last mission in that repo used: permission mode, model, members at most, test command, and instructions. Fields you have already changed are left alone, and a saved mission keeps its own.
- **Instructions for every Director**, in Settings, Missions: standing rules added to every mission, so you do not retype them.

## 1.4.1 (2026-12-02)

A full audit of 1.4.0: the daemon, missions, the board, the desktop shell, and the docs.

### New

- **The Flight Director stays after landing**, so you can ask it about the work. It used to be stopped with its crew, leaving a tile that took no typing. Stop or close it when you are done, and its worktree and branch go then.
- **Abandon mission...** and **Resume the Director** for a mission whose Director ended before landing. Abandon stops everything and removes the mission's worktrees; nothing lands, and work that was never merged stays on its branch. Any mission that has not landed can be abandoned from its view.
- A mission now says when it is waiting on you: **Landing is waiting**, with the reason (for example uncommitted changes in your checkout), and **stopped before landing**, each with a toast.

### Fixed

Safety:

Missions:

- Cleanup after a landing removes the worktree folders. A session that had just been stopped could still hold files open, which left every folder on disk (hundreds of megabytes) though git no longer knew them. Cleanup now waits, tries again, and removes what git left behind.
- A mission's flights show as stopped once it has landed. The board could keep showing "done" for flights that had ended: the daemon now checks each flight before sending the list, so one bad value cannot leave the board showing old state.
- A note from FlightDirector to the Director is no longer typed while you are writing in the Director's tile, which sent your half-written prompt along with it.
- A plan proposed again with the same member names raises its toast again.

- A malformed request to FlightDirector's local port, which any program on the PC could send, no longer stops the daemon and every flight with it.
- FlightDirector's own git commands no longer run a repo's git hooks. A `post-checkout` hook ran when a launch made a worktree, and `post-merge` and `reference-transaction` hooks ran when a mission landed.
- **Approve** can no longer approve a plan you have not seen: if the Director proposes a new plan in the moment your approval is on its way, you are shown the new one instead.
- A member's edit to a file another member owns is refused however the path is written, including Windows long paths (`\\?\C:\...`) and Git Bash paths (`/c/...`).
- The Director can land only once you have approved its current plan, and landing waits for every member that started, including ones a later plan dropped. No member starts after a mission has landed.
- A stopped or crashed flight can no longer use the mission board: a stopped Director's leftover programs cannot start or steer members.
- "Allow like this" on a PowerShell call covers that program in a plain command, not every PowerShell command. It is no longer offered for programs that only run another command (`env`, `sudo`, `xargs`, `bash`, `cmd`, `pnpm exec`, and the like).
- Permission cards mark line breaks in a command with `[new line]`, so a second command on a new line no longer reads as part of the first.
- An owned path with alternatives, such as `src/**/*.{ts,tsx}`, now protects those files. It used to match nothing, so any member could edit them. "." in an owned path means the folder it is in, and "." alone means the whole repo.
- An owned-files glob with many wildcards can no longer stall every flight's edits.
- `claude` is no longer looked for through a `PATH` entry that is not a full path, which could have run a `claude.cmd` from inside a flight's own folder.
- The Files editor refuses to save inside `.git` for a flight started in a `.git` folder.
- Restart to update refuses an installer name with a drive letter or wildcard, and no longer leaves a failed copy in the temp folder.
- Folder opens a flight's folder only while that folder exists.

Missions:

- A mission is refused when its base is not a local branch (a tag, `origin/main`, or `Main` for `main`), instead of starting and never being able to land.
- A new mission takes the next free name when an earlier one of that name left any branch behind, so a member never starts on old work.
- A mission or member whose name ends in ".lock" gets a branch git accepts, so it can start.
- A Flight Director you prompted by hand before its brief was typed now hears from its crew and about its plan.
- A Flight Director whose tool call fails inside FlightDirector is now told why, instead of seeing the mission board as broken.
- A mission's "plan is ready" and "landed" toasts stay up until you have dealt with them. They used to close the moment they appeared while the Director was still working. Houston no longer goes silent while a plan with a large crew waits for approval.
- Missions are no longer lost when `missions.json` is held by another program while FlightDirector starts, and no longer vanish from the sidebar after a member has been stopped and started many times.
- Worktree launches and missions start from a repo opened through a junction, a symlink, or a subst drive.

The board:

- Empty tiles are filled only by flights new to the board. The tiles made for a mission's crew when you approve its plan are no longer taken by other flights, a launch's board stays just the launched flights, and a hidden flight stays hidden.
- A flight that starts in the background (a mission member, a flight whose pop-out closed) no longer takes the keyboard from the tile you are typing in.
- A mission view tab stays in the last and in saved layouts instead of becoming an empty tile.
- Resume and Start again put the flight back in its own tile when the board has an empty tile.
- A tile removed just after a resize no longer sends its old size over the next tile's or the pop-out's.
- Closing the Launch dialog or the switcher gives focus back to where it was, and Tab stays inside every dialog.
- Arrowing through Go to file or the switcher keeps the picked row in view, and Match case in Find searches again at once.
- A pop-out no longer says its flight is not running while it connects.
- A flight no longer stays on working when Claude sends a hook with a message in an unexpected shape.

Files and Git:

- The file editor stays on screen, with your unsaved changes, when the file can no longer be read; a failed Reload from disk or Overwrite with mine says why.
- The Files and Git panel no longer shows an error after the focused flight is closed.
- The Git panel and file tree refresh within about 2 seconds while a repo keeps changing, instead of waiting for it to go quiet.
- The file tree dims ignored files in folders with long paths.

The app:

- A flight ending while another program (antivirus, an indexer) still held its settings file no longer stops the daemon, and a leftover settings folder no longer keeps FlightDirector from starting.
- Quit and Restart to update still work when the daemon has stopped answering.
- FlightDirector exits when it cannot start, instead of staying hidden and blocking the next start.
- Swapping the keys of "next flight" and "show or hide" now works; it used to report one of them as held by another app.
- Opening the app with a damaged `settings.json` no longer shows an error from whichever request read it second.
- The guide no longer says FlightDirector makes merge commits, and saved launches are said to be under Saved launches.
- `pnpm update-app` refuses a version with leading zeros or one whose tag already exists, before it commits anything.

### Changed

- Red is only for a flight that needs you: errors, conflicts, and failing checks are amber, pending checks blue, and deleted files and closed pull requests dimmed.
- Branch names with a part that starts with "." or ends in ".lock" are refused up front, as git would. `claude` flag values with control characters are refused.
- The guide covers Find in a tile and Edit file on a diff.
- The spec, README, and brand guide match 1.4.0: missions are in the feature table and in **Where data lives** (`missions.json` and the mission logs), and the spec no longer describes the removed merge queue or the manual Constellation launch as current.
- Tests have 30 seconds each, so `pnpm verify` passes on a busy machine.

## 1.4.0 (2026-12-02)

### New

- **Missions, led by a Flight Director.** In **Launch**, switch to **Mission**, choose a repo, and say what you want done. That starts the Flight Director: one flight you talk to, which plans a crew, runs it, and lands the result, with no branches, merges, or cleanup left for you.
  - **You approve the plan.** The Director reads the repo and proposes a crew: as few members as the goal needs, each with a task and the files it owns. The plan shows under the mission in the sidebar, and nothing starts until you click **Approve** (or **Change...** to tell it what to do differently). Only the plan you read is approved: if the Director changes it as you click, you are shown the new one instead. Then the board makes room for the crew and each member starts in its own worktree on its own branch.
  - **No collisions.** A member's edit to a file another member owns is refused before it happens, with the owner named, and the Director is told.
  - **Permissions come to you.** When a member (or the Director) needs one, a card under the mission says who wants to do what, with the whole command, and **Allow**, **Allow like this**, or **Deny** with an optional reason. **Allow like this** lasts for the rest of the mission and covers only plain commands of the same kind (the card says which); anything with a pipe, a chain, or a redirect always asks. The flight's own tile asks too; whichever you answer first wins. No agent can approve anything for you.
  - **It finishes the job.** The Director merges each member's work into its own branch, runs the tests, and lands the result on your base branch: fast-forward only, never pushed, and only when your checkout of that branch has no uncommitted changes (otherwise it waits and tells you why). Then FlightDirector stops the crew and removes the mission's worktrees and branches.
  - **You can see everything.** The sidebar says what each mission is doing. Click its name for the mission view: the goal, the plan, permissions waiting on you, the crew and what each is doing, and a log of every step, kept on disk after the mission ends. A toast tells you when a plan is ready and when a mission has landed.
  - **Advanced** sets the mission name, base branch, permission mode, model, how many members at most, a test command, and instructions for the Director, or lets you **write the crew yourself**. **Save mission** keeps one for one click from the sidebar, and Settings, **Missions**, sets what new missions start with.

### Changed

- Electron 45.6.0, Vite 8.4.1, and pnpm 10.34.9, with no known advisories left in the dependencies.
- Missions replace manual Constellation. The Launch dialog's switch is **Flights** or **Mission**; a constellation you saved before starts as a mission with its crew written. Overlap and conflict warnings and the members' shared board carry on inside missions.

### Removed

- The **Merge...** button on constellation members, and the merge queue behind it: the Flight Director merges and lands the work.

## 1.3.0 (2026-12-02)

### New

- The Launch dialog starts with a clear **Flights** or **Constellation** switch, and a tip under it says what to do next as you fill it in, with a link to the right part of the guide. **?** in its heading opens the guide too, and the field labels are shorter, with the detail in their tooltips.

### Changed

- Hovering a flight in the sidebar shows its actions on one overlay covering the whole row, fading in after a moment so moving down the list does not flash every row. Nothing underneath shows through or gets cut off ("idle" no longer reads "idl"), clicking anywhere but a button still shows the flight, and Stop, Close, and Remove worktree sit apart at the right end. Tab reaches the actions and Esc leaves them. A flight's own tooltip (folder, task, last message) now appears beside the sidebar instead of over the list. The list view's row actions put Stop and Close last, as in the sidebar.

### Fixed

- A terminal scrolling in another tile (any flight that is working) no longer cancels the tooltip you are waiting for.
- `F1` in the file editor opens the editor's own command palette again, not the guide.
- Settings and the guide no longer say a flight that needs you always raises a toast: it does while FlightDirector is not in front, unless the flight is muted.

## 1.2.0 (2026-12-02)

### New

- Tooltips on the controls that need explaining: every Launch and Constellation field (task, branch, base branch, brief, permission mode, model, extra folders), the Git panel's sections, Settings actions, the resume banner, saved layouts, and more. They are the app's own: dark like the board, shown after a short rest instead of the slow Windows ones, by keyboard focus too, and placed so they do not cover the field below.
- A guide to the whole app: press `F1`, or click **?** at the bottom right of the sidebar or at the top of Settings. It explains flights, the board, what each status dot means, launches, worktrees, constellations, each flight's actions, layouts, Files and Git, and lists your hotkeys as they are currently set, with topics at the top to jump between. `F1` can be changed in Hotkeys like any other.

## 1.1.0 (2026-12-02)

### New

- **Constellation**, the first step of swarm mode: turn on **Constellation** in the Launch dialog to run several flights on one repo at once. Add the repo, then **Add member** for each task. Every member gets its own worktree on its own branch (`constellation/<name>/<member>`, editable), all cut from one base branch, and its first prompt is a shared brief followed by its own task. The sidebar groups members under the constellation's name and base, the list view names each member's constellation, and membership survives Resume, Start again, and a restart. A constellation can be saved like any launch, so it is one click from the sidebar. Launching a constellation that is already running (to retry its failed members, say) adds to it instead of starting a second one on the same branches. Hover a member's row to see its task.
- Constellation overlaps: when two members edit the same file, both rows say so in amber ("Also edited by web: src/routes/login.ts"), with every shared file in the tooltip, and the constellation's heading counts the shared files. A file that would also conflict is warned about once, as the conflict. Nothing is blocked; it is a heads-up before the branches are merged.
- Constellation conflict prediction: after a member finishes a turn, FlightDirector checks whether its committed work would conflict with each other member's branch, or with the base, if merged today. A member that would conflict says so in amber ("Would conflict with web: src/routes/login.ts"), and the constellation's heading counts them. The check runs only when a branch has moved, comes back on its own after a restart, and never changes the repo's branches or files.
- Constellation board: every member of a constellation gets four tools from FlightDirector (an MCP server named `flightdirector`, set up only for that member, never in your Claude config). `what_is_everyone_doing` shows each member's task, branch, status, the files it edited, overlaps, and predicted conflicts; `list_flights` lists the members; `post_note` and `read_notes` let members leave each other short notes, such as "I am changing the login route". Members can use them without a permission prompt. You can read the notes too: **Notes** under the constellation's heading.
- Constellation merges: a finished member's row has **Merge...**, which shows how many commits it would merge and whether it would conflict, then asks you to confirm. Each merge goes into the constellation's own landing branch (`constellation/<name>/landing`, created from the base the first time), one at a time; a member that would conflict is refused and the files are named. Merge is offered once a member has finished (not while it is working or waiting on you), and a merged member's row says "Merged into the landing branch" until it commits something new. Your base branch, checkout, and working folders are never touched and nothing is pushed: merge the landing branch into your base yourself when you are ready.

## 1.0.0 (2026-12-01)

The first release for daily use: launch and run many flights, see which one needs you, and review what each one changed, with resume after Quit, a crash, or a reboot.

### New

- **Recent** in the sidebar lists the last 10 folders you started flights in. Click one to start a flight there, or **Launch...** to open the Launch dialog with it filled in. A worktree flight's folder is listed as its repo, and a folder that no longer exists is struck through. The Launch dialog lists recent folders too, one click to add each.
- **Recent** in the sidebar shows the 5 newest folders with **More** for the rest, and its heading collapses the section; open or closed is remembered. Flights that need you stay in view instead of being pushed below the fold.
- Saved launches are listed under **Launch** in the sidebar. Click one to start all of its flights, without opening the Launch dialog.
- One follow-up prompt for several flights: in the list view, tick the flights, write the prompt above the table, and **Send**. Only flights that are idle or done get it; ones that are working, starting, or need you are skipped and named, so a prompt never answers a permission prompt or question. A flight that was just sent a prompt is skipped until Claude takes it, so a double click never types it twice.
- Flights can be renamed: **Rename** on a flight's row in the flight list or list view. The tab, switcher, pop-out, and toasts use the new name, and a resumed flight keeps it, so two flights in one folder can be told apart. Clear the name to go back to the folder name.
- The resume banner can dismiss one previous flight: each row has **Dismiss** beside **Resume**, and the banner's own button is now **Dismiss all**.
- An exited flight with no conversation to resume (for example one that exited at sign-in or the trust prompt) offers **Start again**, which starts it in the same tile with the same folder, flags, name, color, and worktree, instead of only Close.
- List view rows have the same actions as the flight's sidebar row: Pop out and Stop while it runs, and Resume, Close, and Remove worktree once it has exited, not just Open and Mute.
- The Files view has a **Go to file** box: type part of a file's path to list matching files, then Enter or click to open one in the editor, without expanding folders. In a repo it searches the files git tracks plus new ones that are not ignored.
- The Git panel has a **Branch changes** section: every file the branch changed since it left its base, each opening a diff of the whole change, so reviewing a worktree flight no longer means opening each commit. A worktree flight now compares against the branch it was launched from (its launch's base, or the branch the repo had checked out) instead of always `main`.
- A diff tab of a file in the working tree has **Edit file**, which opens that file in the editor, so fixing a line you spotted in a diff takes one click.
- The list view has **Folder** (opens the flight's folder or worktree in Explorer) and **Copy path** on each row.
- GitHub links Claude prints in a tile (a new PR, an issue) are underlined and open in your browser on click. Other links stay plain text, since FlightDirector opens only GitHub links.
- Optional toast when a flight finishes: turn on **Toast when a flight finishes** under Settings, and each run that ends while FlightDirector is not in front raises one toast with the start of Claude's last message. Off by default; finished flights are never red.
- The board reopens where you left it (size, position, and maximized), and a pop-out opens where the last one was, as long as that spot is still on a connected display.
- Find in a terminal's scrollback: `Ctrl+Alt+F` in a focused tile or pop-out opens a find bar with Next, Previous, and Match case. The hotkey can be changed under **Hotkeys**.
- The terminal font size can be changed under **Settings**, Terminal (9 to 24 px, 13 by default). It applies to every tile and pop-out right away.
- The font size under **Settings** now applies to diff tabs and the file editor too, not only the terminal tiles.
- The tray icon's menu lists the flights that need you and the ones that finished, and clicking one shows that flight. Its summary and tooltip now count finished flights too, for example "3 flights, 1 needs you, 2 finished".
- The tray menu lists at most 10 flights (the ones that need you first) and then says how many more there are, so **Show FlightDirector** and **Quit FlightDirector** stay on screen with many flights.
- The daemon's messages and errors are now kept in `%APPDATA%\FlightDirector\logs\daemon.log` (up to about 2 MB), and **Open logs folder** in Settings opens it. If the daemon stops unexpectedly, the dialog shows the last lines of that log.
- A flight that gets no status from Claude within 20 seconds of starting (because its hooks are not reaching FlightDirector, for example with hooks turned off in your Claude settings) now says so in the flight list and list view, with what to check. If it was launched with a first prompt, **Send first prompt** types it by hand.
- A flight that stops unexpectedly (its `claude` process exits with an error) raises one Windows toast, unless it is muted, and the next-flight hotkey visits it after unseen finished runs until you focus it. Stopping a flight yourself raises nothing.
- Settings lists the launch worktrees still on disk, including ones left by closed, cleared, or dismissed flights, with their branch and uncommitted file count, and can remove them (the branch is kept). A worktree a running flight is in cannot be removed.
- Settings now lists a worktree from an ad hoc launch after its flight is closed, even after a restart, so it can still be removed there. FlightDirector remembers the repos it made launch worktrees in (`worktree-repos.json`) and forgets one once it has none left.
- Launch: **Extra folders** lets every flight in a launch use more folders (`--add-dir`), and saving a launch keeps them.
- A finished flight shows the start of Claude's last message under its status in the list view, and in its flight row's tooltip, until you send the next prompt.
- A flight shows needs-you, and Houston alerts you, when Claude asks you a question or an MCP server asks for input, not only on permission prompts.
- `Ctrl+C` in a tile copies the selected text instead of interrupting Claude, like Windows Terminal; with nothing selected it still goes to Claude. `Ctrl+Shift+V` pastes text, and `Ctrl+V` still goes to Claude for pasting images.

### Changed

- The board reads more calmly with 4 or 8 tiles. Each tile is a framed screen with a gap between tiles, the focused tile has a brighter frame, and a tile with a flight that needs you is framed in red. Each tile's header shows the flight's status in words, and tiles whose flight is done, idle, or exited dim until you focus or hover them, so working flights and the ones that need you stand out.
- A flight's row buttons (Rename, Pop out, Mute, Stop, and the rest) now sit over its status line instead of its name, so clicking a flight's name in the list always shows it instead of renaming it or popping it out.
- The global next-flight hotkey is now `Ctrl+Alt+F12` instead of `Ctrl+Alt+N`, which took AltGr+N (for example `ń` on a Polish keyboard) in every app while FlightDirector ran. If you changed it under **Hotkeys**, your choice is kept.
- The installer and update download are about 55 MB smaller: they no longer carry node-pty's builds for other platforms, its debug symbols, or its sources. `pnpm package` stops if a file node-pty loads on Windows x64 is missing from the build.
- The daemon keeps 1000 lines of scrollback per flight instead of 5000, the same as a tile shows, so long-running flights use less memory and resizing tiles is faster.
- Tiles no longer flash blank when you change the layout: each tile shows its last screen at once and swaps in the flight's live screen in the same frame. (Leaving the list view can still show blank tiles for a moment; see #104.)
- Resumed flights get the same `claude` flag checks as new ones; a saved flight with other flags is no longer offered.

### Fixed

- A flight you interrupt with Esc, or whose permission prompt you decline with Esc, no longer stays working or red until its next prompt: it shows done once Claude has waited about a minute (Claude Code's `idle_prompt` notification), since an interrupted turn sends no `Stop`.
- The Files view opens a file that is not UTF-8 text (for example an older ANSI `.bat` or `.ini`) read-only and says why, instead of letting a save replace every accented or special character in it.
- Quit and **Restart to update** now ask before closing the board when a file in the Files view has unsaved changes, not only when a flight is working. If the daemon stops unexpectedly, its Restart dialog says that unsaved editor changes will be lost.
- **Send first prompt** no longer loses the launch prompt when Claude is still asking whether to trust the folder: the prompt stays pending until Claude takes it, and is typed again once the session starts. The button and the hooks-missing help now say to answer the trust prompt first.
- Clicking Resume or Start again twice (or in the row and the list view at once) starts one flight, not two `claude` processes on the same session.
- A launch worktree whose folder you deleted in Explorer no longer breaks its launch ("cwd is not a directory") or fails to remove in Settings ("spawn git ENOENT"): launching again recreates it on the same branch, and Remove clears git's leftover record.
- Removing a worktree that two exited flights share (launching again reuses it) now clears both, so the other row no longer offers Resume into a folder that is gone. Removal from a flight's row and from Settings follow the same rules, and both refuse while any running flight is in the worktree.
- A hook event with a very long message (for example an MCP request over 4096 characters) still turns the flight red: the message is cut for display instead of the whole event being refused.
- Quit waits (up to a second) for the daemon's pending saves, so the last change before quitting, such as a flight that just became resumable, is not lost.
- **Restart to update** quits only once the installer has started. If Windows or antivirus blocks it, FlightDirector stays open with its flights and Settings says why, instead of closing with no update.
- If the board cannot start (for example because `layouts.json` or `settings.json` is briefly held by another program), the error now has a **Retry** button, so the window no longer has to be closed and reopened.
- If `flights.json` cannot be read (for example while another program holds it), the board now says that flights are not being saved for resume, until the file can be read again. Before, only the daemon log said so.
- The Git panel's unstaged diff could follow a link out of the repo, and showed no unstaged diffs for a repo at the root of a drive. It now resolves links the same way the Files view does.
- In the Git panel, commit dates older than a week were shown in UTC, so an evening commit could show the next day.
- The Files view could not open a file whose name starts with two dots (such as `..notes.md`), and switching flights quickly could show the previous flight's files.
- A hook event over 1 MB (for example after Claude wrote a large file) was cut off, so the session reported a failed hook and the flight's status could stay stale.
- After the daemon was restarted, pop-out windows kept showing their old flights and ignored typing. They now close with the restart, and a pop-out that loses its connection says so.
- If `flights.json` could not be saved (for example, while antivirus or a backup tool held it open), the daemon stopped and took every flight with it. The save now retries briefly, and a failure is logged instead.
- A previous flight that failed to resume (its folder missing, or `claude` briefly not on PATH) lost its resume offer for good. It now stays offered so you can try again, and **Resume all** still lays out the flights that did start.
- One flight with a malformed Claude session id in `flights.json` made every resume offer disappear. Only that record is skipped now, and such ids are no longer saved.
- A saved file that failed to load (`launches.json`, `layouts.json`, `settings.json`, or `flights.json`, after a hand edit or a stricter release) read as empty and was overwritten by the next save. The original is now kept next to it as `<name>.corrupt-<time>.json`, and the valid launches, layouts, and resume offers in it are kept. The Launch dialog no longer saves if the saved launches failed to load.
- On keyboard layouts with AltGr (German, Polish, and others), AltGr characters such as `[` or the euro sign triggered app hotkeys instead of being typed in the terminal or editor.
- Esc did not close Settings or Hotkeys right after opening them, because neither took focus. Both now take focus when they open and give it back when they close.
- A layout preset, a saved layout, a launch, or **Resume all** closed file tabs with unsaved edits without asking. They now ask first, and you can cancel.
- A worktree launch whose flight failed to start (for example from a folder git does not check out, or with `claude` not on PATH) left the new worktree on disk with no flight to remove it. The worktree is now removed again; its branch stays. A missing `claude` is now reported as a launch error instead of a server error, and leaves no hook settings file behind.
- Moving focus to another flight left the previous flight's branch, changes, commits, and pull request in the Git view until the new repo had been read. It now shows that it is reading the repository instead.
- Pasting more than 64K characters into a terminal tile did nothing. A long paste is now sent in pieces and reaches Claude whole.
- Closing a flight or clearing exited flights closed their file tabs with unsaved edits without asking, and edits typed while a file was saving were marked saved. Both now keep the unsaved mark and ask before closing.
- If an update failed after you confirmed it (for example, the installer could not be copied), closing the window then quit FlightDirector and stopped every flight. Closing now hides the window again.
- After resuming a stopped flight in place, its file and diff tabs still pointed at the old flight, so saving a file failed with "unknown flight". They now follow the resumed flight and keep unsaved edits.
- Saving a file from the Files view removed its UTF-8 BOM. Files that mix line endings open read-only, since saving them would rewrite every line ending, and such files no longer show a false "changed on disk" conflict.
- In a large repo where `git status` is slow, the Files view could miss a change made while a status was running and keep showing old colors until the next change.
- The list view's **Since** column did not advance while no flight changed, so a flight waiting on you for minutes could still say "just now". It now updates every 30 seconds.
- If `layouts.json`, `launches.json`, `settings.json`, or `flights.json` was briefly held by another program (antivirus, an indexer, or a backup tool) when FlightDirector read it, it read as empty and the next save overwrote it. The read is now retried, and a file that still cannot be read is never saved over: the daemon reports the error, or for `flights.json` waits until it can read it.
- On a PC whose port range was widened (common with Hyper-V, WSL, or Docker), the daemon could be given a port that the board is not allowed to connect to. It now picks another port when that happens.
- A diff tab that once failed to load kept showing the error after a later refresh worked, and hid the diff until the tab was closed and opened again.
- After **Remove worktree** on an exited flight, its row still offered **Resume** or **Start again**, which could only fail because the folder was gone. Those actions are now hidden, the daemon says the worktree was removed if asked anyway, and such a flight is not offered for resume after a restart.

### Performance

- While the board is closed to the tray, its tiles stop drawing flight output, so long sessions in the tray use less CPU and battery. Opening the board again restores each terminal from the flight's snapshot. The Git view also runs at most one repository summary at a time per repo, and changes in `obj`, `.venv`, and `.gradle` folders no longer refresh it.
- The side panel and tabs do less work while Claude edits a repo. File and diff tabs that are not shown wait until they are, an unchanged file is not sent to its tab again, diff tabs keep their scroll position when they refresh, and collapsing a folder in the Files view also closes the folders inside it. The Git view lists the first 500 files of each change list and says how many more there are.
- While the board is closed to the tray, the Git and Files views and open diff and file tabs no longer run git on every repo change; they catch up once when the board is shown again.
- When a flight's repo holds your home folder (because the home folder is itself a git repo), the Git and Files views no longer rerun a full `git status` every time FlightDirector saves its own data or Claude writes a session file.
- Settings lists launch worktrees faster with many flights and resume offers: each repo is listed once, a few at a time, instead of two git runs per folder one after another.
- The Git view starts fewer `git` processes while Claude edits a repo: the daemon reuses a folder's repo root for a few seconds instead of asking git on every summary, diff, pull request, and commit request. The Files view also forgets the listings of folders inside a collapsed folder.

### Security

- Security hardening: the Git and Files views' git queries ignore a repo's `core.fsmonitor` setting, and flights start `claude` without cmd.exe searching the flight's folder for programs.
- **Restart to update** now refuses an update folder that other users of the PC can change, and says which users. A builds folder on a second drive usually is, through the drive's default permissions. `pnpm package` now makes `release\dist` private each time it packages and stops if it is still shared; a custom builds folder must be made private by hand (see `docs/SPEC.md`, Updates) or replaced with another folder.
- Security hardening: each flight gets its own hook token, accepted only for that flight's hook events, instead of the daemon's API token, which every program Claude ran could read. An update now runs a private copy of the installer that is checked again just before it runs. The installed app ignores `FD_UI_URL` (the dev server address), and the app's IPC handlers answer only its own windows.

## 0.1.9 (2026-11-29)

- A polished interface in the Ops Black brand: the sidebar leads with the mark, the two actions, and your flights, with layout and panel controls grouped at the foot; every field, menu, and dialog shares one dark style (no more white inputs); terminals, editors, and tabs share one surface; the flight switcher is compact; headings are sentence case.

## 0.1.8 (2026-11-29)

- A simple editor: files opened from the Files view can be edited and saved with `Ctrl+S`. Unsaved changes show a dot on the tab, and closing asks first. If Claude changed the file since you opened it, the save stops and offers to reload it or overwrite it with yours.
- Launch: switching a flight's own **Prompt** off and on again keeps what you typed.
- Plainer startup text ("Starting FlightDirector..."), and the list view's empty message mentions **Launch**.

## 0.1.7 (2026-11-29)

- Launch: each flight can have its own first prompt (the **Prompt** button on its row) instead of the shared one.
- Fixed: loading a saved launch whose flights had different first prompts, then saving it, gave every flight the first one's prompt.
- `pnpm update-app` tags each release commit (`vX.Y.Z`).

## 0.1.6 (2026-11-29)

The FlightDirector brand.

- New mark and icons: a wall of six screens, one flagged red for the flight that needs you, in the Ops Black palette. The tray lights the red screen only while a flight needs you.
- The empty board and Settings show the mark and wordmark; primary buttons are light on dark.
- `pnpm brand` draws the mark, lockup, README banner, and GitHub social card. See [`docs/BRAND.md`](docs/BRAND.md).
- Fixed: the brand mark would not have shown in the installed app, because small images were inlined in a form its security policy blocks.

## 0.1.5 (2026-11-29)

Ending flights.

- **Stop** a running flight from the flight list. It stays resumable, including after a restart.
- **Resume** an exited flight with its conversation, in the same tile, with the same name, color, and worktree.
- **Close** an exited flight, or **Clear exited** for all of them.
- Fixed: one flight failing to start no longer stops the rest of a launch; the dialog names each failure and keeps only those ticked.
- Fixed: **Remove worktree** refuses while another flight is running in the same worktree.

## 0.1.4 (2026-11-29)

Launches, worktrees, and the Files view.

- **Launch** (`Ctrl+Shift+L`): start flights in several folders at once, or a saved launch, with a first prompt, permission mode, and model. Each flight gets a name and an accent color.
- Optional git worktree per launched flight, reused when you launch again; **Remove worktree** once it has exited, with a warning for uncommitted changes. The branch is always kept.
- **Files** view in the side panel (`Ctrl+Alt+E`): the flight's folder as a tree with git colors; files open read-only.
- The side panel can be resized from the keyboard.
- Fixed: diff and file tabs came back as empty tiles after a restart.
- Fixed: the list view showed a blank board.
- Fixed: diff markers and the Find buttons drew as empty boxes.

## 0.1.3 (2026-11-29)

- The first FlightDirector app icon on the window, taskbar, installer, and tray.

## 0.1.2 (2026-11-29)

- No user-facing changes; the first version delivered through in-app updates.

## 0.1.1 (2026-11-29)

The first installable release, covering milestones M0 to M3 and M5.

- Many Claude Code sessions ("flights") in tiles: 1, 2, 4, or 8 tile presets, saved layouts, and pop-out windows for another monitor.
- Live status from Claude Code hooks: starting, working, needs you, done, idle, exited.
- Houston: a toast, taskbar badge, and tray dot when a flight needs you, `Ctrl+Alt+N` to jump to it, and per-flight mute.
- The git panel: branch, changes, commits, Monaco diffs, and the pull request's checks.
- Close hides to the tray and keeps flights running; Quit stops them and offers to resume each one next time.
- The flight switcher (`Ctrl+Alt+K`), list view (`Ctrl+Alt+L`), rebindable hotkeys, and `Ctrl+Alt+Space` to show or hide the app.
- A Windows installer, and updates offered in **Settings** when a new build is ready.
