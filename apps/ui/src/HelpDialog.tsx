import { HOTKEY_LABELS, HotkeyAction, resolveHotkeys, SUPPORT_URL } from '@fd/shared';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { useDialogFocus } from './dialogFocus';
import { PageNav, usePageTop } from './PageNav';
import { STATUS_LABEL, StatusDot } from './StatusDot';
import type { ShownStatus } from './shownStatus';
import { useBoard } from './store';

/** What each status dot means, in the order a flight usually goes through them. */
const STATUS_HELP: [ShownStatus, string][] = [
  ['starting', 'Claude is starting up in the folder.'],
  ['working', 'Claude is busy. Leave it be.'],
  [
    'background',
    'Its turn ended, but a subagent or shell command it started still runs. Claude starts a turn by itself when that finishes, so it is not done yet. You can still type to it.',
  ],
  [
    'needs-you',
    'Claude is waiting on you: a permission prompt, a question, or an MCP server asking for input. The tile turns red, and Houston raises a toast (when FlightDirector is not in front) and a tray alert.',
  ],
  ['done', 'A run finished and you have not looked at it yet.'],
  [
    'stopped',
    'Its last turn ended on an error, such as the usage limit or Claude being overloaded, so the work is not finished. The row says why; prompt it to go on.',
  ],
  ['idle', 'Waiting for your next prompt, and you have seen its last run.'],
  [
    'asleep',
    'Idle for long, so FlightDirector ended its Claude Code to free memory. Nothing is lost: open it, type to it, or prompt it, and it wakes with its conversation. Settings, Claude Code says after how long, or never.',
  ],
  [
    'paused',
    'Its turn stopped at the usage limit, and it continues by itself at the time on its row, when the limit resets. Cancel continue in its menu leaves it to you.',
  ],
  [
    'scheduled',
    'Waiting, with a schedule it set (/loop, a wakeup, or a cron) that starts its next turn by itself. Stop ends it and its schedule.',
  ],
  ['exited', 'Claude has stopped. Resume it, start it again, or close it.'],
  [
    'error',
    'Claude exited with an error, such as a crash. The row shows its exit code; resume it or start it again.',
  ],
];

/**
 * Where to ask a question or report a bug: SUPPORT.md in the repo, on GitHub. Electron main opens
 * only https://github.com links, plus the one fixed donation link.
 */

/** The guide's topics, in order, for the contents row at its top. */
export const HELP_TOPICS = [
  { id: 'basics', label: 'Basics' },
  { id: 'statuses', label: 'Status dots' },
  { id: 'starting', label: 'Starting flights' },
  { id: 'missions', label: 'Missions' },
  { id: 'assistant', label: 'Assistant' },
  { id: 'phone', label: 'Phone and other devices' },
  { id: 'rows', label: 'Flight actions' },
  { id: 'tiles', label: 'Tiles' },
  { id: 'files-git', label: 'Files and Git' },
  { id: 'list', label: 'List view' },
  { id: 'quit', label: 'Quit and resume' },
  { id: 'settings', label: 'Settings' },
  { id: 'hotkeys', label: 'Hotkeys' },
  { id: 'support', label: 'Support' },
] as const;
export type HelpTopic = (typeof HELP_TOPICS)[number]['id'];

/** The topic the guide shows. */
const PageContext = createContext<HelpTopic>('basics');

/** One topic in the guide, a page of its own: a heading and its paragraphs or list. */
function Topic({ id, title, children }: { id: HelpTopic; title: string; children: ReactNode }) {
  const page = useContext(PageContext);
  return (
    <section
      id={`help-${id}`}
      role="tabpanel"
      aria-labelledby={`help-${id}-title`}
      hidden={page !== id}
    >
      <h3 id={`help-${id}-title`}>{title}</h3>
      {children}
    </section>
  );
}

/**
 * How FlightDirector works, in one place: opened from the ? beside Settings, the ? in Settings,
 * or F1, optionally at one topic. Each topic is a page of its own, picked from the list on the
 * left, so a page rarely needs scrolling. Plain reference text; the status legend and hotkeys come from
 * the app itself, so they always match.
 */
export function HelpDialog({ onClose, topic }: { onClose: () => void; topic?: HelpTopic }) {
  const settings = useBoard((s) => s.settings);
  const hotkeys = resolveHotkeys(settings);
  const dialog = useDialogFocus<HTMLDivElement>();
  const [page, setPage] = useState<HelpTopic>(topic ?? 'basics');
  const pageBox = usePageTop(page);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog; the Close button does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: the Close button is the keyboard path
    <div className="switcher-backdrop" onClick={onClose}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="settings help paged"
        role="dialog"
        aria-modal="true"
        aria-label="How FlightDirector works"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="hotkeys-head">
          <span>How FlightDirector works</span>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="paged-body">
          <PageNav
            label="Topics"
            idPrefix="help-"
            pages={HELP_TOPICS}
            current={page}
            onPick={setPage}
          />
          <PageContext.Provider value={page}>
            <div className="page help-body" ref={pageBox}>
              <Topic id="basics" title="The basics">
                <p>
                  A <strong>flight</strong> is one Claude Code session in a folder. FlightDirector
                  runs many at once and shows them on the <strong>board</strong>: each flight in a
                  tile, with the full list in the sidebar. <strong>Houston</strong> is how it gets
                  your attention: a red tile, a toast, and a dot on the tray icon when a flight
                  needs you.
                </p>
                <p>
                  Rest the pointer on a control (or reach it with Tab) for a tooltip saying what it
                  does. Press <code>{hotkeys.help}</code> any time to open this guide. Closing the
                  window keeps every flight running; only Quit stops them.
                </p>
              </Topic>

              <Topic id="statuses" title="What the dots mean">
                <ul className="help-statuses">
                  {STATUS_HELP.map(([status, text]) => (
                    <li key={status}>
                      <StatusDot status={status} />
                      <strong>{STATUS_LABEL[status]}</strong>
                      <span>{text}</span>
                    </li>
                  ))}
                </ul>
                <p>
                  When a flight asks for a permission, it gets a line under{' '}
                  <strong>Waiting on you</strong> at the top of the flight list. Click it, and its
                  card takes the place of the tiles: one at a time, the rest in a list beside it,
                  with the whole command, <strong>Allow</strong>, and <strong>Deny</strong>. After
                  an answer the next one comes up, and Esc brings the board back as it was. Each
                  answer is for that one call. <strong>Allow like this</strong> also allows calls
                  like it from that flight until it ends: the card says how much that covers, and
                  calls that should always ask do not offer it. The flight's row counts them; click
                  the count to take them back. Claude's own prompt stays in the flight's tile, and
                  answering there works too. With the flight list collapsed, a red count on the rail
                  says how many wait. Only you can answer (here or from a paired phone), or the
                  Assistant once you turn on Full; a mission's flights ask under their mission.
                </p>
                <p>
                  When Claude asks a question with options, it waits there too: pick an option for
                  each question, or <strong>Other</strong> to write your own, then{' '}
                  <strong>Answer</strong>. The menu in the flight's tile still works, and the first
                  answer wins.
                </p>
                <p>
                  A question, or something the Assistant needs your OK for, also opens in a window
                  over the board once you stop typing. <strong>Answer later</strong> puts it away
                  until something new asks; it stays under <strong>Waiting on you</strong>.
                  Settings, Notifications turns the window off.
                </p>
              </Topic>

              <Topic id="starting" title="Starting flights">
                <ul>
                  <li>
                    <strong>+ Flight</strong> starts one flight in a folder you pick.
                  </li>
                  <li>
                    <strong>Launch</strong> starts several at once: add folders, tick the ones to
                    start, and give them a first prompt, a permission mode, and a model.{' '}
                    <strong>Save launch</strong> keeps the set, and it then appears under{' '}
                    <strong>Saved launches</strong> in the sidebar, one click to start.{' '}
                    <strong>Save as launch...</strong> on a flight's row, or for the selected
                    flights in the selection bar, opens Launch already filled in with them, ready to
                    name and save; the Assistant, a mission's crew, and the sign-in flight are left
                    out.
                  </li>
                  <li>
                    Tick <strong>Worktree</strong> on a launch row to give that flight its own git
                    worktree on its own branch, so it never edits the same files on disk as another
                    flight. <strong>Remove worktree</strong> on an exited flight deletes the folder
                    and keeps the branch.
                  </li>
                  <li>
                    On a repo with open GitHub issues (and the GitHub CLI signed in), a launch row
                    has an <strong>Issue</strong> picker: the issue you pick becomes that flight's
                    first prompt, and its worktree branch is <code>issue-&lt;number&gt;</code>.
                  </li>
                  <li>
                    <strong>Clone a repo...</strong> in Launch clones an https or ssh address into a
                    new folder you name, ready to start flights in.
                  </li>
                  <li>
                    <strong>Recent</strong> in the sidebar lists the folders you used last; click
                    one to start a flight there.
                  </li>
                  <li>
                    To go on with a conversation you had with Claude Code in a terminal or VS Code,
                    choose <strong>Past conversation...</strong> on its launch row, or run{' '}
                    <strong>Continue a past conversation...</strong> from the command palette.
                    Claude Code lists the folder's conversations in the flight's tile, and you
                    choose one there. From then on it is a flight like any other.
                  </li>
                </ul>
              </Topic>

              <Topic id="missions" title="Missions: a Flight Director and its crew">
                <h4>Start</h4>
                <p>
                  Click <strong>Mission</strong> at the top of the sidebar (or press{' '}
                  <code>{hotkeys.mission}</code>; it is also a switch in Launch), choose a repo, and
                  say what you want done. That starts the <strong>Flight Director</strong>: one
                  flight you talk to, which reads the repo and plans a crew of members, each with a
                  task and the files it owns.
                </p>
                <h4>Approve</h4>
                <p>
                  Nothing starts until you approve its plan. The mission view opens with it when it
                  is ready (<strong>Review plan</strong> under the mission opens it too):{' '}
                  <strong>Approve</strong>, or <strong>Change...</strong> to say what to do
                  differently. Then each member starts in its own worktree on its own branch; the
                  crew shows it as <strong>setting up</strong> while it installs, until its first
                  edit.
                </p>
                <h4>While it runs</h4>
                <p>
                  Members cannot edit each other's files: such an edit is refused, and the member is
                  told to ask the Director. A permission a member needs comes to you as a card under
                  the mission; only you allow or deny it. <strong>Allow like this</strong> also
                  allows plain commands of the same kind for the rest of the mission (the card says
                  which).
                </p>
                <h4>Landing</h4>
                <p>
                  The Director merges the members' work, runs the tests, and lands it on your base
                  branch: fast-forward only, never pushed, and it waits if your checkout has
                  uncommitted changes. Then it removes the crew's worktrees and branches, and stays
                  so you can ask it about the work. If it ends before landing, the mission offers{' '}
                  <strong>Abandon mission...</strong> (nothing lands) and{' '}
                  <strong>Resume the Director</strong>.
                </p>
                <h4>Advanced and templates</h4>
                <p>
                  <strong>Advanced</strong> sets the base branch, permission mode, model, crew size,
                  test command, and instructions, or lets you{' '}
                  <strong>Write the crew yourself</strong>. The chips above the goal are templates;{' '}
                  <strong>Save as template</strong> keeps yours, and Settings, Missions holds them
                  with the defaults and the instructions every Director gets.{' '}
                  <strong>Save mission</strong> puts one under <strong>Saved launches</strong>, and{' '}
                  <strong>Mission history</strong> opens past missions read-only, with a filter by
                  name, repo, or how they ended, and <strong>Remove from history</strong> in a past
                  mission's view.
                </p>
              </Topic>

              <Topic id="assistant" title="The Assistant: an agent you can ask">
                <p>
                  The <strong>Assistant</strong> is one more Claude Code session, pinned at the top
                  of the flight list, and at the top of the list view with a box to ask it and its
                  quick actions. It is on unless you turn it off in Settings, Assistant, and keeps
                  its conversation from one run to the next. Click its row, or press{' '}
                  <code>{hotkeys.assistant}</code> from any app, then ask in plain words: what needs
                  you, what each flight did today, how a mission is going, which issues a repo has
                  open. It runs in its own folder in the app's data, not in one of your repos.
                </p>
                <h4>Limited</h4>
                <p>
                  It starts in Limited. It reads the app through tools FlightDirector gives it and
                  acts through them: it starts launches and missions, types a prompt into a flight
                  waiting for its next prompt, and stops flights. Anything past its limits waits on
                  a <strong>The Assistant asks</strong> card under Waiting on you, with{' '}
                  <strong>Allow</strong> and <strong>Deny</strong>: a start with a looser permission
                  mode than yours, with Claude in Chrome, or in a whole drive, your home folder, or
                  the app's data, a stop of a flight that waits on you, and every close of a flight
                  or removal of a worktree. It can look at this window: a picture of the whole
                  window, other flights' tiles included, goes to its Claude session. It never types
                  into a flight that needs you, nor a command (text that starts with /, !, or #),
                  and cannot answer a permission card, approve a plan, land a mission, or change a
                  setting.
                </p>
                <p>
                  You can write to it while it works: it reads that after the step it is on.{' '}
                  <strong>Stop</strong> on its row ends what it is doing and keeps the conversation;{' '}
                  <strong>End session</strong>, in the list view, ends its session.
                </p>
                <h4>Full</h4>
                <p>
                  <strong>Full</strong> ("act as me") is off until you turn it on in Settings,
                  Assistant, behind a warning. Then it acts as you, without asking: it answers
                  permission cards (never its own), approves plans, lands and abandons missions,
                  closes flights, removes worktrees, and changes settings. Stopping or closing a
                  flight that waits on you still asks. It is dangerous: anything it reads (an issue,
                  a README, a flight's output) could steer it. It can never turn Full on itself, and
                  each time FlightDirector starts it is back in Limited until you click{' '}
                  <strong>Keep Full</strong> on the board. In Full it can also use this window with
                  the mouse and keyboard, never its own controls, the Assistant, Hotkeys, and
                  Devices settings, detailed logging, or an app hotkey; the board then says{' '}
                  <strong>The Assistant is using the app</strong> with <strong>Stop</strong>, and
                  your own mouse or keyboard stops it at once.
                </p>
                <h4>Quick actions and Repeat</h4>
                <p>
                  <strong>Quick actions</strong> above its terminal (and in the command palette, as
                  "Assistant: ...") type a saved prompt to it with one click; one that ends with ...
                  is left for you to finish. <strong>Repeat...</strong> runs one every few minutes
                  on its own, always at Limited, with a line showing when it runs next and{' '}
                  <strong>Stop</strong>; after a restart the board asks before it repeats again.
                  Settings, Quick actions holds your own, and Settings, Assistant log everything it
                  did in the app.
                </p>
                <p>
                  A finished reply raises no toast and is not counted in the tray; when the
                  Assistant needs you, it shows red like any flight. It is left out of Clear
                  finished, Clear exited, the selection bar, and the list view's ticks. If it exits,
                  its row offers <strong>Start Assistant</strong>.
                </p>
                <p>
                  <strong>Remote Control</strong> in Settings, Assistant (off until you turn it on)
                  starts the Assistant so you can reach it from Claude Duet, claude.ai, or the
                  Claude app while you are away. Ask it what needs you: it tells you what each
                  waiting flight asks, and passes on your answers. Anyone signed in to your
                  claude.ai account can reach it then, and in Full act as you. Its row shows{' '}
                  <strong>Remote</strong> while it runs that way.
                </p>
              </Topic>

              <Topic id="phone" title="Phone and other devices">
                <p>
                  Use FlightDirector from your phone, or from another PC's browser, over your own
                  Tailscale network. It is off until you turn it on in Settings,{' '}
                  <strong>Devices</strong>, and it is new: expect rough edges. Tailscale must be on
                  this PC and the other device, signed in to the same tailnet. Tailscale needs one
                  serve command: <strong>Set up for me</strong> runs it, or <strong>Copy</strong> it
                  and run it yourself. Nothing is reachable from the public internet.
                </p>
                <p>
                  <strong>Pair a device</strong> shows a QR code to scan with a phone's camera. On
                  another PC, open the address shown there in a browser and type the code. It works
                  once, for five minutes. Settings then shows the device's name and tailnet login:{' '}
                  <strong>Allow</strong> it only if it is yours. A paired device is as powerful as
                  sitting at this PC, so <strong>Remove</strong> a lost one at once.
                </p>
                <p>
                  A paired device can watch and type into flights, answer permission cards, approve
                  plans, start and stop flights, use Files and Git, and talk to the Assistant.
                  Settings, the Assistant's level, and pairing stay at the PC.
                </p>
                <p>
                  With FlightDirector on two PCs, each board shows its own flights. Pair each PC's
                  browser with the other to reach both. To ask either PC's Assistant to start a
                  flight there without Tailscale, turn on{' '}
                  <strong>Reachable from Claude Duet</strong> in Settings, Assistant on each. To
                  take the work itself along, use <strong>Move to another computer...</strong>
                </p>
              </Topic>

              <Topic id="rows" title="Each flight's row">
                <ul>
                  <li>
                    Click a flight to show it in the active tile, or drag it onto any tile or edge.
                    While you drag, every tile is outlined, and the one under the pointer shows
                    where the flight would go.
                  </li>
                  <li>
                    With the list sorted by start, drag a flight onto another row to move it there:
                    a line shows where it would land. <code>Alt+Up</code> and <code>Alt+Down</code>{' '}
                    move the focused row. The order is remembered. A mission's flights stay together
                    under its heading, and ended flights stay in the Ended group.
                  </li>
                  <li>
                    A row says how long the flight has been in its status ("needs you 12m"), then
                    the start of what it asks, or of Claude's last message once a run has finished.
                    Beside the name are its worktree's branch, if it has one, and a small icon for
                    where the flight is: shown in a tile, in a tab, in no tile, or in its own
                    window.
                  </li>
                  <li>
                    Right-click a flight for its menu, or press the Menu key or Shift+F10 on it, or
                    use the button at the right edge of its row. The actions below are all in it;{' '}
                    <strong>Stop</strong> or <strong>Resume</strong> is also a button on the row
                    when you point at it.
                  </li>
                  <li>
                    A flight a usage limit stopped has <strong>Continue at...</strong>: at the time
                    the limit resets, the app types continue into it. When two flights in one
                    folder, or in worktrees of one repo, edit the same file, their rows say{' '}
                    <strong>Also edited by</strong> the other, in amber.
                  </li>
                  <li>
                    The list view's Activity column says how long a flight's turns took and how many
                    tokens its replies used (hover for the breakdown); a mission's header adds up
                    its Director and crew. The line at the foot of the flight list says how much of
                    your Claude plan's usage is used and when it resets, amber from 80%.
                  </li>
                  <li>
                    By keyboard: <code>{hotkeys.flightList}</code> moves focus to the flight list.
                    Up and Down move between rows, Home and End go to the ends, and Enter shows the
                    flight. Left and Right collapse and expand a mission or the Ended group. On a
                    flight, <code>F2</code> renames it and <code>Delete</code> closes it once it has
                    ended. Tab passes the whole list in one step.
                  </li>
                  <li>
                    To act on several flights together, select them: <code>Ctrl+click</code> a row
                    (or press Space on it), and <code>Shift+click</code> for every row from the last
                    one to this one. A bar at the foot of the list then offers <strong>Stop</strong>
                    , <strong>Stop and close</strong>, <strong>Close</strong>, <strong>Mute</strong>{' '}
                    (or <strong>Unmute</strong>), <strong>Show</strong>,{' '}
                    <strong>Save as launch</strong>, and <strong>Prompt</strong>, each with the
                    number of selected flights it applies to. A flight that a filter or a collapsed
                    group hides is deselected. <code>Esc</code> clears the selection.
                  </li>
                  <li>
                    <strong>Rename</strong> gives it a name of its own. <strong>Mute</strong>{' '}
                    silences Houston for it (its tile still turns red). <strong>Pop out</strong>{' '}
                    opens it in its own window, for example on another monitor.
                  </li>
                  <li>
                    <strong>Stop</strong> ends a running flight; one with a conversation stays
                    resumable. <strong>Resume</strong> restarts an exited flight with its
                    conversation. <strong>Start again</strong> restarts one that had no
                    conversation. <strong>Close</strong> removes an exited flight, and{' '}
                    <strong>Clear exited</strong> removes them all. A flight whose run is done or
                    idle has <strong>Stop and close</strong> (or <code>Delete</code> on its row),
                    and <strong>Clear finished</strong> does that for every such flight in no
                    mission, with one question and one Undo.
                  </li>
                  <li>
                    <strong>Hand off to a new flight...</strong> in its menu starts a fresh session
                    on the same work, for a conversation that has grown long. Its first prompt is
                    made of the branch, commits, changes, and Claude's last message, and you can
                    edit it first. In the same folder, the old flight is stopped and stays
                    resumable; a new worktree leaves it running.
                  </li>
                  <li>
                    <strong>Move to another computer...</strong> in its menu packs the work that is
                    only on this PC into one file: commits that are not pushed, stashes, uncommitted
                    changes, new files, the ignored files you tick, and a handoff text. The flight
                    is stopped first, and the project is only read. Copy the file to the other PC
                    yourself; it is not encrypted.
                  </li>
                  <li>
                    <strong>Open a moved project...</strong> in Launch, or on the empty board, sets
                    such a file up on the other PC in a new folder. You see what it holds first,
                    then what matches, and can start a flight with the handoff text. Each stash
                    comes back as a branch: <code>git stash apply moved-stash-1</code>.
                  </li>
                  <li>
                    <strong>Back into a project that is already here</strong>, on the same page, is
                    for the way home: the work is added to the old project as new branches. If the
                    folder is as it was when you packed it, you can then switch it to the moved
                    work. Nothing is merged, and what the files held is kept as a branch.
                  </li>
                  <li>
                    <strong>Activity</strong>, at the foot of the list, says what happened across
                    all flights and missions since the app started, newest first, and marks what is
                    new since you last looked. A click on a line goes to that flight or mission.
                  </li>
                  <li>
                    Stop asks on the row itself: <strong>Yes</strong> or <strong>No</strong>, and{' '}
                    <code>Esc</code> or a few seconds with no answer is No. Close does not ask. A
                    line at the foot of the list offers <strong>Undo</strong> for a few seconds (
                    <code>Ctrl+Z</code> in the list does the same), and the flight is closed for
                    good only once that line goes.
                  </li>
                </ul>
              </Topic>

              <Topic id="tiles" title="Tiles and layouts">
                <ul>
                  <li>
                    <strong>Layout</strong> at the foot of the sidebar switches between 1, 2, 4, and
                    8 tiles, or the list view. Drag tile edges and tabs to arrange them your way,
                    and <strong>Save current</strong> to keep an arrangement under a name.
                  </li>
                  <li>
                    In a tile, select text and press <code>Ctrl+C</code> to copy it. With nothing
                    selected, <code>Ctrl+C</code> goes to Claude (it interrupts). Paste text with{' '}
                    <code>Ctrl+V</code> or <code>Ctrl+Shift+V</code>, or right-click (with text
                    selected, right-click copies it), as in Windows Terminal. Paste an image with{' '}
                    <code>Alt+V</code>, Claude Code's image paste on Windows.
                  </li>
                  <li>
                    <code>{hotkeys.findInTile}</code> finds text in the focused tile's scrollback:
                    Enter for the next match, Shift+Enter for the previous one, Esc to close.
                  </li>
                </ul>
              </Topic>

              <Topic id="files-git" title="Files and Git">
                <ul>
                  <li>
                    The side panel shows the focused flight's folder. <strong>Files</strong> is a
                    tree with git colors: click a file to open it in a simple editor, and{' '}
                    <code>Ctrl+S</code> saves. <strong>Go to file</strong> finds one by part of its
                    path, and <strong>Find in files</strong> finds text in them and opens a hit at
                    its line.
                  </li>
                  <li>
                    A Markdown file's tab has <strong>Edit</strong>, <strong>Split</strong>, and{' '}
                    <strong>Preview</strong>: the preview shows it rendered, unsaved edits included.
                    Its links open other files of the flight, or GitHub pages; nothing in it runs,
                    and nothing is loaded from the web. A picture file opens in a viewer, fit to the
                    tab or at its actual size.
                  </li>
                  <li>
                    A file path a flight prints in its tile, such as <code>src/app.ts:42</code>, is
                    a link when it is one of the flight's files: click it to open the file at that
                    line.
                  </li>
                  <li>
                    <strong>Git</strong> shows the branch, uncommitted changes, what the branch
                    changed since its base, recent commits, and the pull request if there is one.
                    Click a file for a read-only diff; a diff of a file in the working tree has{' '}
                    <strong>Edit file</strong>, which opens it in the editor. The Git panel never
                    stages, commits, or pushes. FlightDirector itself never commits: its only change
                    to your branches is landing a mission you approved, fast-forward only.
                  </li>
                </ul>
              </Topic>

              <Topic id="list" title="The list view and the switcher">
                <ul>
                  <li>
                    The list view shows every flight as a row, most urgent first, with the
                    permission message when one is blocked. Tick flights and write one prompt above
                    the table to send it to each one that is idle or done. With{' '}
                    <strong>Send when it finishes</strong> ticked, a flight still working gets it
                    when its turn ends; its row menu has <strong>Cancel queued prompt</strong>.
                  </li>
                  <li>
                    The switcher finds a flight by typing part of its name or folder. Type{' '}
                    <code>&gt;</code> first for a command: any of the app's actions, with its
                    hotkey, or a flight's own, such as <strong>Stop: api</strong>. Type{' '}
                    <code>?</code> first to search what every flight's terminal shows: pick a line
                    and its flight opens with Find on it.
                  </li>
                </ul>
              </Topic>

              <Topic id="quit" title="Quit and resume">
                <p>
                  Quit stops every flight cleanly. Next time, a banner offers to resume each
                  previous flight with its conversation, one by one or all at once. Nothing restarts
                  without asking.
                </p>
              </Topic>

              <Topic id="settings" title="Settings">
                <p>Pick a page from the list on the left:</p>
                <ul>
                  <li>
                    <strong>Notifications</strong>: a toast for each finished run, and one when a
                    pull request's checks fail.
                  </li>
                  <li>
                    <strong>Font size</strong>: the terminals' text.
                  </li>
                  <li>
                    <strong>Hotkeys</strong>: change any of them.
                  </li>
                  <li>
                    <strong>Worktrees</strong>: where launch worktrees go, and the ones on disk,
                    with one button to remove every clean one.
                  </li>
                  <li>
                    <strong>Prompts</strong>: follow-ups you send often, each a chip above the
                    prompt boxes that fills it in without sending it.
                  </li>
                  <li>
                    <strong>Missions</strong>: what new missions start with, your goal templates,
                    and instructions for every Director.
                  </li>
                  <li>
                    <strong>Repos</strong>: each repo's own defaults for launches and missions
                    there, with the gitignored files to copy into its new worktrees and a setup step
                    for Claude to run first in them.
                  </li>
                  <li>
                    <strong>Rules</strong>: calls that are never allowed, or that always ask you, in
                    every flight. A command is matched from its start, each part of a chain or a
                    pipe by itself, and a file by its path or name. A command that cannot be read
                    for sure asks you.
                  </li>
                  <li>
                    <strong>Assistant</strong>: whether it runs, its permission mode and model,
                    Claude in Chrome, Remote Control, Limited or Full, your quick actions, and the
                    Assistant log.
                  </li>
                  <li>
                    <strong>Devices</strong>: Tailscale, and paired phones and PCs.
                  </li>
                  <li>
                    <strong>Connected apps</strong>: let another app on this PC show your flights.
                    Connect it by typing or pasting the six digits it shows; <strong>Remove</strong>{' '}
                    ends it at once. It cannot answer a permission.
                  </li>
                  <li>
                    <strong>Claude Code</strong>: whether it is signed in, and{' '}
                    <strong>Sign in to Claude Code</strong>, which runs its own sign-in in a tile.
                    The line at the foot of the flight list says how long the sign-in is good for.
                  </li>
                  <li>
                    <strong>Updates</strong>: the version, and updates from GitHub Releases.
                  </li>
                  <li>
                    <strong>Logs</strong>: <strong>Detailed logging</strong> (off unless you turn it
                    on: a step-by-step record of what the app does, for finding a bug, kept on this
                    PC, and <strong>Delete traces</strong> to remove it),{' '}
                    <strong>Record a bug</strong> (that record for a few minutes while you make the
                    bug happen), the logs folder, <strong>Copy diagnostics</strong> (a report for a
                    bug, with paths, names, and tokens removed), <strong>Send feedback</strong>, and
                    the support page.
                  </li>
                  <li>
                    <strong>About</strong>: the license, third-party notices, the changelog,
                    support, and donations.
                  </li>
                </ul>
              </Topic>

              <Topic id="hotkeys" title="Hotkeys">
                <table className="help-hotkeys">
                  <tbody>
                    {HotkeyAction.options.map((action) => (
                      <tr key={action}>
                        <td>{HOTKEY_LABELS[action]}</td>
                        <td className="binding">{hotkeys[action]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="muted">Change them in Settings, under Hotkeys.</p>
              </Topic>

              <Topic id="support" title="Support">
                <p>
                  Support is on GitHub, in FlightDirector's repository: Discussions for questions,
                  Issues for bugs and requests. It is best effort, with no guaranteed response time.
                  For a bug, say which version you run and what you did, and paste the report from{' '}
                  <strong>Copy diagnostics</strong> in Settings instead of the logs.
                </p>
                <div className="row">
                  <button
                    type="button"
                    title="Open SUPPORT.md on GitHub in your browser: where to ask, and what to put in a bug report"
                    onClick={() => window.fd.openExternal(SUPPORT_URL)}
                  >
                    Open the support page on GitHub
                  </button>
                  <button
                    type="button"
                    title="Write a bug report or an idea, then open it on GitHub's new-issue page to submit it"
                    onClick={() => useBoard.getState().openFeedback()}
                  >
                    Send feedback...
                  </button>
                </div>
              </Topic>
            </div>
          </PageContext.Provider>
        </div>
      </div>
    </div>
  );
}
