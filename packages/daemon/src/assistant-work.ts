// What the Assistant is doing now, and why its last turn ended early (docs/SPEC.md, Assistant,
// #693): one short line for its row and the list view. The app writes it from the tool the
// Assistant called and how many flights that names, never from what the Assistant says, and never
// with a prompt, a command, or a file in it.
import path from 'node:path';
import type { AssistantWorkInfo, FlightInfo, HookPayload } from '@fd/shared';
import { BOARD_SERVER } from './hook-settings.js';
import { ASK_TOOL, AT_REST } from './status.js';

/** What it does between tools. */
export const THINKING = 'Thinking';

interface Call {
  /** The flight the call names, as the list shows it, or "a flight". */
  flight: string;
  /** "3 flights", or the one flight's name. */
  flights: string;
  input: Record<string, unknown>;
}

const issue = ({ input }: Call) =>
  Number.isInteger(input.issue) ? `issue #${input.issue}` : 'an issue';

/** Each of the app's tools for the Assistant, in plain words. */
export const APP_STEPS: Record<string, (call: Call) => string> = {
  app_status: () => 'Reading your flights',
  board_digest: () => 'Checking what changed',
  changes_since: () => 'Checking what changed',
  flight_detail: (c) => `Reading ${c.flight}`,
  mission_detail: () => 'Reading a mission',
  list_cards: () => 'Reading the permission cards',
  get_settings: () => 'Reading the settings',
  list_launches: () => 'Reading your saved launches',
  list_issues: () => 'Reading the GitHub issues',
  issue_detail: (c) => `Reading ${issue(c)}`,
  start_launch: (c) => `Starting ${c.flights}`,
  start_mission: () => 'Starting a mission',
  prompt_flight: (c) => `Prompting ${c.flight}`,
  prompt_flights: (c) => `Prompting ${c.flights}`,
  waiting_questions: () => 'Reading what your flights ask',
  relay_answer: (c) => `Passing your answer to ${c.flight}`,
  set_followup: (c) => `Noting your answer about ${c.flights}`,
  stop_flight: (c) => `Stopping ${c.flight}`,
  close_flight: (c) => `Closing ${c.flight}`,
  close_flights: (c) => `Closing ${c.flights}`,
  remove_worktree: (c) => `Removing the worktree of ${c.flight}`,
  answer_card: () => 'Answering a permission card',
  approve_plan: () => 'Approving a plan',
  land_mission: () => 'Asking for a mission to land',
  abandon_mission: () => 'Abandoning a mission',
  set_settings: () => 'Changing the settings',
  resume_flight: (c) => `Resuming ${c.flight}`,
  list_previous: () => 'Reading the flights of the last run',
  resume_previous: () => 'Resuming a flight of the last run',
  rename_flight: (c) => `Renaming ${c.flight}`,
  mute_flight: (c) => `${c.input.muted === false ? 'Unmuting' : 'Muting'} ${c.flight}`,
  change_plan: () => 'Asking for another plan',
  search_output: () => 'Searching the terminals',
  mission_log: () => "Reading a mission's log",
  send_first_prompt: (c) => `Sending the first prompt of ${c.flight}`,
  clone_repo: () => 'Cloning a repository',
  clone_status: () => 'Checking a clone',
  window_look: () => 'Looking at the window',
  window_click: () => 'Clicking in the window',
  window_type: () => 'Typing in the window',
  window_key: () => 'Pressing a key in the window',
  window_scroll: () => 'Scrolling in the window',
  ask_user: () => 'Asking you',
};

/** What a line of its log without an outcome did, for the tools that say it by the flight. */
const DONE: Record<string, string> = {
  start_launch: 'started',
  prompt_flight: 'prompted',
  prompt_flights: 'prompted',
  stop_flight: 'stopped',
  close_flight: 'closed',
  close_flights: 'closed',
  resume_flight: 'resumed',
};

/** What a stopped turn had done by then: "2 flights prompted, 1 other action". Pure. */
export function doneText(tools: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    const did = Object.hasOwn(DONE, tool) ? (DONE[tool] as string) : '';
    counts.set(did, (counts.get(did) ?? 0) + 1);
  }
  const others = counts.get('') ?? 0;
  counts.delete('');
  const parts = [...counts].map(([did, n]) => `${n} flight${n === 1 ? '' : 's'} ${did}`);
  if (others > 0) {
    parts.push(`${others} ${parts.length ? 'other ' : ''}action${others === 1 ? '' : 's'}`);
  }
  return parts.length ? `You stopped it. Done by then: ${parts.join(', ')}.` : 'You stopped it.';
}

/** Claude Code's own tools: only the kind of step, never the command or the file. */
const OWN_STEPS: Record<string, string> = {
  Bash: 'Running a command',
  PowerShell: 'Running a command',
  Read: 'Reading a file',
  Glob: 'Looking for files',
  Grep: 'Searching files',
  Edit: 'Editing a file',
  Write: 'Writing a file',
  NotebookEdit: 'Editing a file',
  WebFetch: 'Reading a web page',
  WebSearch: 'Searching the web',
  Agent: 'Waiting for a subagent',
  Task: 'Waiting for a subagent',
  ToolSearch: THINKING,
  [ASK_TOOL]: 'Asking you',
};

/** A tool call in plain words. `nameOf` gives a flight's name by its id, or null. Pure. */
export function stepText(
  tool: string,
  raw: unknown,
  nameOf: (flightId: string) => string | null,
): string {
  const app = `mcp__${BOARD_SERVER}__`;
  if (!tool.startsWith(app)) {
    if (tool.startsWith('mcp__claude-in-chrome__')) return 'Using Chrome';
    return Object.hasOwn(OWN_STEPS, tool) ? (OWN_STEPS[tool] as string) : 'Using a tool';
  }
  const name = tool.slice(app.length);
  if (!Object.hasOwn(APP_STEPS, name)) return 'Using the app';
  const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const named = (id: unknown) => (typeof id === 'string' ? nameOf(id)?.slice(0, 60) : null);
  const list = Array.isArray(input.flights) ? input.flights : [];
  const text = (APP_STEPS[name] as (call: Call) => string)({
    flight: named(input.flight) ?? 'a flight',
    flights: list.length === 1 ? (named(list[0]) ?? 'a flight') : `${list.length} flights`,
    input,
  });
  return input.preview === true
    ? `Checking first: ${text[0]?.toLowerCase()}${text.slice(1)}`
    : text;
}

/** Why an Interrupt hook ended its turn. Pure. */
export function interruptNote(payload: HookPayload): string {
  if (payload.reason === 'permission_denied') return 'Stopped: a permission it needed was denied.';
  return payload.source === 'user' ? 'You stopped it.' : 'Claude Code stopped it.';
}

export class AssistantWork {
  readonly #flights: () => FlightInfo[];
  readonly #show: (flightId: string, work: AssistantWorkInfo) => void;
  readonly #now: () => number;
  #work: AssistantWorkInfo = {};
  /** The tools whose actions the turn that runs has done. */
  #done: string[] = [];
  #stopping = false;
  /** Aborted by the user's Stop: a call part way through does no more. */
  #stop = new AbortController();

  constructor(deps: {
    flights: () => FlightInfo[];
    /** Put the line on the Assistant's flight, for every window and phone. */
    show: (flightId: string, work: AssistantWorkInfo) => void;
    now?: () => number;
  }) {
    this.#flights = deps.flights;
    this.#show = deps.show;
    this.#now = deps.now ?? Date.now;
  }

  #me(): FlightInfo | undefined {
    return this.#flights().find((f) => f.role === 'assistant' && !f.exit);
  }

  #set(work: AssistantWorkInfo): void {
    this.#work = work;
    const me = this.#me();
    if (me) this.#show(me.id, work);
  }

  /** One of its actions was done, as its log has it. */
  did(tool: string): void {
    if (Object.hasOwn(APP_STEPS, tool)) this.#done.push(tool);
  }

  /** Aborted once the user stops the work a call belongs to; at once for one that comes as it ends. */
  stopSignal(): AbortSignal {
    return this.#stop.signal;
  }

  /**
   * The user's Stop (#694): no call of the turn does anything more from now on, and `end` ends
   * the turn. Returns whether it did.
   */
  async stop(end: () => Promise<boolean>): Promise<boolean> {
    if (this.#stopping) return true;
    this.#stopping = true;
    this.#stop.abort();
    this.#set({ doing: 'Stopping', since: this.#now() });
    try {
      const ended = await end();
      if (ended) this.#set({ note: doneText(this.#done) });
      else this.#set({ doing: THINKING, since: this.#now() });
      return ended;
    } finally {
      this.#stopping = false;
      this.#stop = new AbortController();
    }
  }

  /** Why the turn that runs did not get all it needed: kept until the next turn starts. */
  note(note: string): void {
    this.#set({ ...this.#work, note });
  }

  #doing(doing: string): void {
    this.#set({ ...this.#work, doing, since: this.#now() });
  }

  /** A hook of any flight's, before the registry applies it. A subagent's own steps do not count. */
  hook(flightId: string, payload: HookPayload): void {
    const me = this.#me();
    if (me?.id !== flightId || payload.agent_id || this.#stopping) return;
    switch (payload.hook_event_name) {
      case 'UserPromptSubmit': {
        // One sent while it works joins that turn: the step in hand goes on.
        const joins = this.#work.doing !== undefined && !AT_REST.includes(me.status);
        if (joins) return;
        this.#done = [];
        this.#set({ doing: THINKING, since: this.#now() });
        return;
      }
      case 'PreToolUse':
        this.#doing(stepText(payload.tool_name ?? '', payload.tool_input, (id) => this.#name(id)));
        return;
      case 'PostToolBatch':
        this.#doing(THINKING);
        return;
      case 'Interrupt':
        this.#done = [];
        this.#set(payload.reason === 'rewind' ? {} : { note: interruptNote(payload) });
        return;
      case 'Stop':
      case 'StopFailure':
        this.#done = [];
        this.#set(this.#work.note ? { note: this.#work.note } : {});
        return;
    }
  }

  #name(flightId: string): string | null {
    const flight = this.#flights().find((f) => f.id === flightId);
    return flight ? (flight.name ?? path.basename(flight.cwd)) : null;
  }
}
