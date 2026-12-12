// The Flight Director's tools (docs/SPEC.md, Flight Director, step 2): proposing a plan, starting
// and steering members, ownership, the log, and the notes FlightDirector types into the Director
// when something happens to its crew. Everything is about the asking Director's own mission.
import {
  AFTER_LANDING,
  branchSlug,
  constellationOverlaps,
  errorText,
  type FlightInfo,
  type FlightRecord,
  type HookPayload,
  landingBranch,
  MissionPlan,
  type MissionPlan as MissionPlanType,
  memberBranch,
  memberBrief,
  memberKey,
  memberLabel,
  OwnedPath,
  ownedKey,
  PROMPTABLE,
  planOwners,
  planProblem,
  sameMemberName,
  settingUp,
} from '@fd/shared';
import { z } from 'zod';
import type { NoteBoard } from './board.js';
import { type CreateOptions, type FlightRegistry, turnErrorText } from './flights.js';
import type { RunGit } from './git.js';
import type { LandingService } from './landing.js';
import type { SettingsStore } from './layouts.js';
import { MissionConflict } from './mission-start.js';
import {
  MAX_OWNERS,
  type MissionRecord,
  type MissionService,
  missionEnded,
  missionFlights,
} from './missions.js';
import type { RefusedEdits } from './ownership.js';
import { samePath } from './path-list.js';
import { startInWorktree, type WorktreeService } from './worktrees.js';

/** What a tool call answers: text for the model, and whether it is an error. */
export interface ToolResult {
  text: string;
  isError?: boolean;
  /** A PNG as base64, for a tool that shows something. */
  image?: string;
}

const error = (text: string): ToolResult => ({ text, isError: true });
const ok = (value: unknown): ToolResult => ({
  text: typeof value === 'string' ? value : JSON.stringify(value),
});

/** The Director-only tools, as MCP lists them. */
export const DIRECTOR_TOOLS = [
  {
    name: 'propose_plan',
    description:
      'Propose the crew: a short summary and the members, each with a name, a task, and the repo-relative files, folders, or globs it owns (owns). The user approves it in the app; start_member works only after that. A new proposal replaces the last.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        members: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              task: { type: 'string' },
              owns: { type: 'array', items: { type: 'string' } },
            },
            required: ['name', 'task'],
          },
        },
      },
      required: ['members'],
    },
  },
  {
    name: 'start_member',
    description:
      'Start a member of the approved plan, by name, in its own worktree on its own branch cut from your branch as it is now.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
  },
  {
    name: 'send_member',
    description:
      'Send a running member a follow-up prompt. Typed at once into a member that is idle or done. For one that is working it is held and typed when its turn ends, and the answer says so; a second note for the same member joins the first.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, text: { type: 'string' } },
      required: ['name', 'text'],
    },
  },
  {
    name: 'crew_status',
    description:
      "The whole crew: each plan member's task, files owned, status (setting up: in a turn with no file edited and no commit yet, often installing in its fresh worktree, so give it time), branch, commits not yet in your branch, uncommitted files, files edited, overlaps, predicted conflicts, and the start of its last message (member_report has all of it). Also the notes members posted since your last crew_status (read_notes reads them all).",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'member_report',
    description:
      "A member's last message in full, as it ended its latest turn. Use it when the turn report FlightDirector typed to you was cut, or before merging a member whose caveats you have not read.",
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
  },
  {
    name: 'set_owner',
    description:
      'Give a repo-relative file, folder, or glob to a member of the plan, or to nobody (member omitted). A member that was refused an edit this opens is told it can retry, and the answer names it.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, member: { type: 'string' } },
      required: ['path'],
    },
  },
  {
    name: 'stop_member',
    description: 'Stop a running member. Its branch and worktree stay.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
  },
  {
    name: 'land',
    description:
      'When every member is merged into your branch and the tests pass: move the base branch forward to your branch (fast-forward only, nothing pushed), then FlightDirector stops the crew and you and removes the mission worktrees and branches. Refused with what to do first if anything is not ready.',
    inputSchema: {
      type: 'object',
      properties: { summary: { type: 'string' } },
      required: ['summary'],
    },
  },
  {
    name: 'log',
    description:
      'Add a line to the mission log the user sees: decisions, merges, conflicts and how they were resolved, test results.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
] as const;

/**
 * Each Director tool's arguments, checked before the tool runs (#306): a model-driven flight calls
 * these, and a missing or wrong-typed field is an error it can read, not an empty string. They
 * must say what DIRECTOR_TOOLS tells the model (director.test.ts checks).
 */
export const DIRECTOR_INPUTS = {
  propose_plan: z.object({
    summary: z.string().optional(),
    members: z.array(
      z.object({ name: z.string(), task: z.string(), owns: z.array(z.string()).optional() }),
    ),
  }),
  // Names and text are read trimmed.
  start_member: z.object({ name: z.string().trim() }),
  send_member: z.object({ name: z.string().trim(), text: z.string().trim() }),
  crew_status: z.object({}),
  member_report: z.object({ name: z.string().trim() }),
  set_owner: z.object({ path: z.string().trim(), member: z.string().trim().optional() }),
  stop_member: z.object({ name: z.string().trim() }),
  land: z.object({ summary: z.string().trim() }),
  log: z.object({ text: z.string().trim() }),
} satisfies Record<(typeof DIRECTOR_TOOLS)[number]['name'], z.ZodType>;

/** Why a tool's arguments are refused, for the model: the first field that is wrong. */
export function badArguments(tool: string, error: z.ZodError): string {
  const issue = error.issues[0];
  const where = issue?.path.length ? issue.path.join('.') : 'the arguments';
  return `${tool} was called with wrong arguments: ${where}: ${issue?.message ?? 'invalid'}.`;
}

/**
 * A tool's arguments as its input schema leaves them, or why they are wrong: the one check the
 * board's tools and the Director's share (#343). A tool with no schema gets them as sent.
 */
export function toolArguments(
  inputs: Readonly<Record<string, z.ZodType>>,
  tool: string,
  args: Record<string, unknown>,
): { args: Record<string, unknown> } | { error: string } {
  if (!Object.hasOwn(inputs, tool)) return { args };
  const checked = (inputs[tool] as z.ZodType).safeParse(args);
  return checked.success
    ? { args: checked.data as Record<string, unknown> }
    : { error: badArguments(tool, checked.error) };
}

/** What the Director's tools use. */
export interface DirectorServices {
  registry: FlightRegistry;
  missions: MissionService;
  worktrees: WorktreeService;
  settings: SettingsStore;
  /** Read-only git, for crew_status. */
  runGit: RunGit;
  /** Starts a flight as the API does. */
  create: (cwd: string, options: CreateOptions) => Promise<FlightInfo>;
  /** Landing and cleanup (step 6). */
  landing: LandingService;
  /** Prompts for members, held while one is working. */
  outbox: MemberOutbox;
  /** The constellation notes, for the new ones crew_status lists. */
  notes: NoteBoard;
  /** Edits refused so far, so set_owner can tell a member a file is open to it now. */
  refusals: RefusedEdits;
  /** Each member's last message in full, for member_report. */
  reports: MemberReports;
  /** Previous flights still offered for resume (ResumeLog.pending). */
  resumable: () => readonly FlightRecord[];
  /** What the Director tools keep between calls, per server (#328). */
  crew: CrewState;
}

/** What the Director tools keep between calls, for the missions one server knows. */
export class CrewState {
  /** Members being started, by mission: their flights do not exist yet. */
  readonly starting = new Map<string, Set<string>>();
  /** The newest note each mission's crew_status has listed, so the next lists only newer ones. */
  readonly notesSeen = new Map<string, number>();
  /** Missions whose Director's land call is running: abandoning waits until it is over (#369). */
  readonly landing = new Set<string>();

  /** Drop what is kept for missions `known` no longer has (forgotten ones). */
  forgetGone(known: (missionId: string) => boolean): void {
    for (const id of this.notesSeen.keys()) if (!known(id)) this.notesSeen.delete(id);
  }
}

/**
 * Types `text` into a flight as one prompt, if it can take one now: running, idle or done, with
 * no prompt of its own waiting to be taken, and no draft of the user's (pasting now would send
 * their half-written prompt along). Whether it was typed.
 */
function typeInto(registry: FlightRegistry, f: FlightInfo, text: string): boolean {
  if (!live(f) || f.promptPending || !PROMPTABLE.includes(f.status)) return false;
  if (registry.hasDraft(f.id)) return false;
  return registry.promptFlights([f.id], text).sent.length > 0;
}

/**
 * One try-again timer: `schedule` runs `run` once after `ms` unless it is already waiting.
 * Unref'd, so a retry never keeps the daemon from exiting.
 */
class RetryTimer {
  readonly #ms: number;
  readonly #run: () => void;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(ms: number, run: () => void) {
    this.#ms = ms;
    this.#run = run;
  }

  schedule(): void {
    if (this.#timer !== undefined) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#run();
    }, this.#ms);
    this.#timer.unref();
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}

const live = (f: FlightInfo) => f.exit === null;

/**
 * A note as it is typed to a Director: marked as FlightDirector's, with any further lines of it
 * indented, so only the first line of a note ever starts with the mark.
 */
export function directorLine(note: string): string {
  return `[FlightDirector] ${note.trim().replace(/\s*[\r\n]+\s*/g, '\n  ')}`;
}

/** Notes kept for a Director that cannot take them yet. */
export const MAX_QUEUED_NOTES = 50;

/**
 * Notes FlightDirector types into a mission's Director, queued until it is idle or done (its
 * first prompt typed), then sent together as one prompt.
 */
export class DirectorInbox {
  readonly #registry: FlightRegistry;
  readonly #missions: MissionService;
  readonly #queued = new Map<string, string[]>();
  readonly #retry: RetryTimer;

  constructor(registry: FlightRegistry, missions: MissionService, retryMs = 1000) {
    this.#retry = new RetryTimer(retryMs, () => this.flush());
    this.#registry = registry;
    this.#missions = missions;
    registry.onChange(() => this.flush());
  }

  /** Queue a note for a mission's Director and send it as soon as the Director can take it. */
  tell(missionId: string, text: string): void {
    // A Director that is not running takes none, so only the newest are kept.
    const notes = [...(this.#queued.get(missionId) ?? []), text].slice(-MAX_QUEUED_NOTES);
    this.#queued.set(missionId, notes);
    this.flush();
  }

  /** Notes waiting for a mission's Director (for tests and the mission view). */
  queued(missionId: string): string[] {
    return [...(this.#queued.get(missionId) ?? [])];
  }

  flush(): void {
    if (this.#queued.size === 0) return;
    const flights = this.#registry.list();
    for (const [missionId, notes] of this.#queued) {
      if (!this.#missions.get(missionId)) {
        this.#queued.delete(missionId);
        continue;
      }
      const { director } = missionFlights(missionId, flights);
      if (!director || !live(director) || director.promptPending) continue;
      if (!PROMPTABLE.includes(director.status)) continue;
      if (typeInto(this.#registry, director, notes.map(directorLine).join('\n'))) {
        this.#queued.delete(missionId);
      } else {
        // Not sent although idle or done: the user is writing to it, or a prompt was typed a
        // moment ago and Claude has not taken it yet. No change in the flight list may follow,
        // so try again shortly.
        this.#retry.schedule();
      }
    }
  }

  /** Stop retrying (daemon shutdown, tests). */
  dispose(): void {
    this.#retry.dispose();
  }
}

/** The longest note held for one member (a few follow-ups joined), in characters. */
export const MAX_HELD_NOTE = 8000;

/** What became of a prompt for a member: typed now, held, added to one already held, or no room. */
export type MemberSend = 'sent' | 'held' | 'joined' | 'full';

/**
 * Prompts for a mission's members. One is typed at once into a member that is idle or done;
 * otherwise it is held and typed when the member's turn ends, so a prompt in progress is never
 * typed over. One held note per member: a newer one joins it.
 */
export class MemberOutbox {
  readonly #registry: FlightRegistry;
  readonly #missions: MissionService;
  readonly #inbox: DirectorInbox;
  readonly #held = new Map<string, { text: string; waiting: ((typed: boolean) => void)[] }>();
  readonly #retry: RetryTimer;

  constructor(
    registry: FlightRegistry,
    missions: MissionService,
    inbox: DirectorInbox,
    retryMs = 1000,
  ) {
    this.#registry = registry;
    this.#missions = missions;
    this.#inbox = inbox;
    // Try again, then let go of whoever still waits on a note that could not be typed.
    this.#retry = new RetryTimer(retryMs, () => {
      this.flush();
      for (const note of this.#held.values()) {
        for (const then of note.waiting.splice(0)) then(false);
      }
    });
    registry.onChange(() => this.flush());
  }

  /** Type `text` into a member now if it can take a prompt, otherwise hold it for its turn's end. */
  send(member: FlightInfo, text: string): MemberSend {
    const held = this.#held.get(member.id);
    if (!held && typeInto(this.#registry, member, text)) return 'sent';
    const joined = held ? `${held.text}\n\n${text}` : text;
    if (joined.length > MAX_HELD_NOTE) return 'full';
    this.#held.set(member.id, { text: joined, waiting: held?.waiting ?? [] });
    // Idle or done, yet not typed (the user is writing to it, or a prompt was typed a moment
    // ago): no change in the flight list may follow, so try again shortly.
    if (PROMPTABLE.includes(member.status)) this.#retry.schedule();
    return held ? 'joined' : 'held';
  }

  /** The note held for a member, if any (for tests). */
  held(flightId: string): string | undefined {
    return this.#held.get(flightId)?.text;
  }

  /**
   * Runs `then` once the note held for a member has been typed (true), or at once when none is
   * held (false). A note that still cannot be typed a moment later does not keep `then` waiting:
   * it runs with false and the note stays held.
   */
  after(flightId: string, then: (typed: boolean) => void): void {
    const held = this.#held.get(flightId);
    if (!held) {
      then(false);
      return;
    }
    held.waiting.push(then);
    this.#retry.schedule();
  }

  flush(): void {
    if (this.#held.size === 0) return;
    const flights = this.#registry.list();
    for (const [flightId, note] of this.#held) {
      const f = flights.find((x) => x.id === flightId);
      const missionId = f?.constellation?.id;
      if (!f || !live(f) || !missionId) {
        this.#held.delete(flightId);
        if (f && missionId && this.#missions.get(missionId)) {
          this.#inbox.tell(
            missionId,
            `The note held for ${memberLabel(f)} was never typed: it ended first.`,
          );
        }
        for (const then of note.waiting) then(false);
        continue;
      }
      if (!PROMPTABLE.includes(f.status) || f.promptPending) continue;
      if (!typeInto(this.#registry, f, note.text)) {
        this.#retry.schedule();
        continue;
      }
      this.#held.delete(flightId);
      void this.#missions.log(missionId, {
        kind: 'director',
        member: memberLabel(f),
        text: 'Its turn ended, so the held note was sent.',
      });
      for (const then of note.waiting) then(true);
    }
  }

  /** Stop retrying (daemon shutdown, tests). */
  dispose(): void {
    this.#retry.dispose();
  }
}

/** The mission the asking Director leads, or an error saying why there is none. */
function missionOf(s: DirectorServices, me: FlightInfo): MissionRecord | ToolResult {
  if (me.role !== 'director' || !me.constellation) {
    return error("Only a mission's Flight Director can use this tool.");
  }
  const mission = s.missions.get(me.constellation.id);
  return mission ?? error('This mission is not known to FlightDirector any more.');
}

const isResult = (v: unknown): v is ToolResult =>
  typeof v === 'object' && v !== null && 'text' in v;

/** A plan member's running flight, if it has one. */
function memberFlight(mission: MissionRecord, flights: readonly FlightInfo[], name: string) {
  const { members } = missionFlights(mission.id, flights);
  return members.filter((m) => sameMemberName(memberLabel(m), name)).find(live) ?? null;
}

/** A member that is no longer to start once its worktree is made: the reason is the message. */
class MemberRefused extends Error {}

/** start_member, once its checks have passed: the member's worktree, then its flight. */
async function startMember(
  s: DirectorServices,
  mission: MissionRecord,
  member: MissionPlanType['members'][number],
): Promise<ToolResult> {
  const { worktreeRoot } = await s.settings.get();
  // Whether the worktree was made (or found), so a failure says which step failed.
  let inWorktree = false;
  let started: FlightInfo;
  try {
    started = await startInWorktree(
      s.worktrees,
      {
        repo: mission.repo,
        flight: `${branchSlug(mission.name, 'group')}-${branchSlug(member.name, 'member')}`,
        spec: {
          branch: memberBranch(mission.name, member.name),
          base: landingBranch(mission.name),
        },
        root: worktreeRoot,
      },
      async (made) => {
        inWorktree = true;
        // The checkout can take minutes: the user may have abandoned the mission, or the Director
        // landed it or proposed a new plan, meanwhile. Check again, with nothing awaited before
        // the create.
        const now = s.missions.get(mission.id);
        if (!now) throw new MemberRefused('This mission no longer exists.');
        if (missionEnded(now)) throw new MemberRefused('This mission is over.');
        if (!now.plan || !now.approved) {
          throw new MemberRefused(
            'The plan changed while the worktree was made and is not approved yet.',
          );
        }
        // As the plan has it now: a new plan may keep the name with another task or files (#373).
        const current = now.plan.members.find((m) => sameMemberName(m.name, member.name));
        if (!current) throw new MemberRefused(`${member.name} is no longer in the approved plan.`);
        // Branched from the Director's branch, which is also what its conflicts and branch
        // changes are measured against (the worktree's base).
        return s.create(made.cwd, {
          name: current.name,
          args: now.args,
          worktree: made.worktree,
          constellation: { id: now.id, name: now.name },
          task: current.task,
          prompt: memberBrief(now, current),
        });
      },
      // A member's new branch stays when it does not start: the daemon deletes a mission's
      // branches only once it has landed or been abandoned, or its Director failed to start.
    );
  } catch (err) {
    if (!inWorktree) return error(`Could not make ${member.name}'s worktree: ${errorText(err)}`);
    if (err instanceof MemberRefused)
      return error(`${member.name} was not started: ${err.message}`);
    return error(`Could not start ${member.name}: ${errorText(err)}`);
  }
  const branch = started.worktree?.branch ?? memberBranch(mission.name, member.name);
  await s.missions.log(mission.id, {
    kind: 'member',
    member: member.name,
    text: `Started on ${branch}.`,
  });
  return ok(
    `${member.name} started on ${branch}. FlightDirector will tell you here when it finishes a turn.`,
  );
}

/** Runs one Director tool. Unknown tools and wrong arguments are errors the model can read. */
export async function callDirectorTool(
  s: DirectorServices,
  me: FlightInfo,
  tool: string,
  sent: Record<string, unknown>,
): Promise<ToolResult> {
  const found = missionOf(s, me);
  if (isResult(found)) return found;
  const mission = found;
  // Reading and logging go on after the end, while the Director answers the user's questions.
  const afterEnd = ['crew_status', 'member_report', 'log'];
  if (missionEnded(mission) && !afterEnd.includes(tool)) {
    return error(
      mission.landedAt !== null
        ? 'This mission has already landed, so it is over. For more work, the user starts a new mission.'
        : 'The user abandoned this mission, so it is over.',
    );
  }
  // The handlers read only what the schema has checked, never what was sent.
  const given = toolArguments(DIRECTOR_INPUTS, tool, sent);
  if ('error' in given) return error(given.error);
  const { args } = given;
  const flights = s.registry.list();
  // Each case reads its own tool's arguments, as its schema typed them.
  const input = <K extends keyof typeof DIRECTOR_INPUTS>(_tool: K) =>
    args as z.output<(typeof DIRECTOR_INPUTS)[K]>;

  switch (tool) {
    case 'propose_plan': {
      const parsed = MissionPlan.safeParse({ summary: '', ...input('propose_plan') });
      if (!parsed.success) {
        return error(`That plan is not valid: ${parsed.error.issues[0]?.message ?? 'check it'}.`);
      }
      if (parsed.data.members.length > mission.cap) {
        return error(
          `The plan has ${parsed.data.members.length} members; this mission allows at most ${mission.cap}.`,
        );
      }
      const problem = planProblem(parsed.data);
      if (problem) return error(`That plan is not valid: ${problem}`);
      await s.missions.update(mission.id, (r) => ({
        ...r,
        plan: parsed.data,
        approved: false,
        owners: planOwners(parsed.data),
      }));
      await s.missions.log(mission.id, {
        kind: 'plan',
        text: `Plan proposed: ${parsed.data.members.map((m) => m.name).join(', ')}${parsed.data.summary ? `. ${parsed.data.summary}` : ''}`,
      });
      return ok(
        'The plan is shown to the user. Tell them about it briefly and wait: FlightDirector tells you here when they approve it or ask for changes, and start_member works only after approval.',
      );
    }

    case 'start_member': {
      const name = input('start_member').name;
      // A landed mission is over: its crew is stopped and its worktrees and branches removed.
      if (mission.landedAt !== null) return error('This mission has already landed.');
      if (!mission.plan || !mission.approved) {
        return error('The plan is not approved yet. Wait for the user to approve it in the app.');
      }
      const member = mission.plan.members.find((m) => sameMemberName(m.name, name));
      if (!member) {
        return error(
          `${name || 'That member'} is not in the approved plan (${mission.plan.members.map((m) => m.name).join(', ')}).`,
        );
      }
      // Members being started count too: a model often sends several start_member calls at once,
      // and each waits on git before its flight exists.
      const key = memberKey(member.name);
      const pending = s.crew.starting.get(mission.id) ?? new Set<string>();
      if (memberFlight(mission, flights, member.name) || pending.has(key)) {
        return error(`${member.name} is already running.`);
      }
      const running =
        missionFlights(mission.id, flights).members.filter(live).length + pending.size;
      if (running >= mission.cap) {
        return error(
          `${running} members are running, the most this mission allows. Stop one first.`,
        );
      }
      s.crew.starting.set(mission.id, pending.add(key));
      try {
        const result = await startMember(s, mission, member);
        // Started again: no longer left out of the landing.
        const branch = memberBranch(mission.name, member.name);
        if (!result.isError && mission.leftOut?.includes(branch)) {
          await s.missions.update(mission.id, (r) => ({
            ...r,
            leftOut: (r.leftOut ?? []).filter((b) => b !== branch),
          }));
        }
        return result;
      } finally {
        pending.delete(key);
        if (pending.size === 0) s.crew.starting.delete(mission.id);
      }
    }

    case 'send_member': {
      const name = input('send_member').name;
      const text = input('send_member').text;
      if (!text) return error('send_member needs text.');
      const f = memberFlight(mission, flights, name);
      if (!f) return error(`${name || 'That member'} is not running.`);
      const how = s.outbox.send(f, text);
      if (how === 'full') {
        return error(
          `The note held for ${memberLabel(f)} has no room for more (${MAX_HELD_NOTE} characters at most). Send this once it has finished its turn.`,
        );
      }
      await s.missions.log(mission.id, {
        kind: 'director',
        member: memberLabel(f),
        text: `${how === 'sent' ? 'Sent' : 'Held until its turn ends'}: ${text}`,
      });
      if (how === 'sent') return ok(`Sent to ${memberLabel(f)}.`);
      return ok(
        `held until ${memberLabel(f)} finishes its turn${how === 'joined' ? ', with the note already held for it' : ''}`,
      );
    }

    case 'crew_status':
      return ok(await crewStatus(s, mission, flights, me));

    case 'member_report': {
      const name = input('member_report').name;
      const mine = missionFlights(mission.id, flights).members.filter((m) =>
        sameMemberName(memberLabel(m), name),
      );
      if (mine.length === 0) {
        return error(
          mission.plan?.members.some((m) => sameMemberName(m.name, name))
            ? `${name} has not been started, so it has no report.`
            : `${name || 'That member'} is not a member of this mission.`,
        );
      }
      // A member stopped and started again has a flight for each start: the newest report.
      const report = mine.map((m) => s.reports.get(m.id)).findLast((r) => r !== undefined);
      return report === undefined
        ? error(
            `${name} has not finished a turn since FlightDirector started, so there is no report to read. Ask it with send_member.`,
          )
        : ok(report);
    }

    case 'set_owner': {
      const parsed = OwnedPath.safeParse(input('set_owner').path);
      if (!parsed.success) return error('path must be repo-relative, without .. or a drive.');
      const to = input('set_owner').member ?? '';
      if (to && !mission.plan?.members.some((m) => sameMemberName(m.name, to))) {
        return error(`${to} is not in the plan.`);
      }
      const member = to
        ? mission.plan?.members.find((m) => sameMemberName(m.name, to))?.name
        : undefined;
      const key = ownedKey(parsed.data);
      // Answered here: the record would refuse one more, and a thrown error is no tool answer.
      const others = mission.owners.filter((o) => ownedKey(o.path) !== key).length;
      if (member && others >= MAX_OWNERS) {
        return error(
          `This mission already keeps ${MAX_OWNERS} owned paths, the most it can. Give a folder or a glob instead of single files.`,
        );
      }
      const next = await s.missions.update(mission.id, (r) => ({
        ...r,
        owners: [
          ...r.owners.filter((o) => ownedKey(o.path) !== key),
          ...(member ? [{ path: parsed.data, member }] : []),
        ],
      }));
      const text = member
        ? `${parsed.data} now belongs to ${member}.`
        : `${parsed.data} now belongs to nobody.`;
      await s.missions.log(mission.id, { kind: 'ownership', text });
      // A member that was refused one of these files does not know to try again: tell it.
      const told: string[] = [];
      for (const [name, files] of s.refusals.opened(mission.id, next.owners)) {
        const f = memberFlight(mission, flights, name);
        if (!f) continue;
        const list = `${files.slice(0, 20).join(', ')}${files.length > 20 ? ` and ${files.length - 20} more` : ''}`;
        const how = s.outbox.send(
          f,
          `[FlightDirector] The Flight Director changed who owns files in this mission. You were refused an edit to ${list}; you can make it now, so try again.`,
        );
        if (how === 'full') continue;
        told.push(
          `${memberLabel(f)} was refused ${list} earlier and ${how === 'sent' ? 'has been told' : 'is told when its turn ends'} that it can retry.`,
        );
      }
      return ok([text, ...told].join(' '));
    }

    case 'stop_member': {
      const name = input('stop_member').name;
      const f = memberFlight(mission, flights, name);
      if (!f) return error(`${name || 'That member'} is not running.`);
      // Landing leaves out only a member stopped here, never one the user stopped (landing.ts).
      await s.missions.update(mission.id, (r) => ({
        ...r,
        directorStopped: [...(r.directorStopped ?? []), f.id].slice(-200),
        leftOut: [
          ...new Set([
            ...(r.leftOut ?? []),
            f.worktree?.branch ?? memberBranch(r.name, memberLabel(f)),
          ]),
        ].slice(-200),
      }));
      s.registry.stop(f.id);
      await s.missions.log(mission.id, {
        kind: 'member',
        member: memberLabel(f),
        text: 'Stopped by the Director.',
      });
      return ok(`${memberLabel(f)} stopped. Its branch and worktree stay.`);
    }

    case 'land': {
      const summary = input('land').summary;
      if (mission.landedAt !== null) return error('This mission has already landed.');
      // The base moves only for a mission the user approved: never for work no plan covered,
      // and never while a plan they have not read yet waits on its card.
      if (!mission.plan || !mission.approved) {
        const reason = mission.plan
          ? 'The plan is waiting for the user to approve it in the app. Land once they have.'
          : 'The user has not approved a plan for this mission, so nothing can land. Propose one with propose_plan and wait for them to approve it in the app.';
        await s.missions.log(mission.id, { kind: 'landing', text: `Not landed yet: ${reason}` });
        return error(reason);
      }
      // Landing and abandoning exclude each other: the base must never move for a mission the
      // user gave up while git was being asked (#369). Read again, with nothing awaited since.
      if (s.crew.landing.has(mission.id)) return error('A land call for this mission is running.');
      const now = s.missions.get(mission.id);
      if (!now || missionEnded(now)) return error('This mission is over.');
      let landed: Awaited<ReturnType<LandingService['land']>>;
      s.crew.landing.add(mission.id);
      try {
        landed = await s.landing.land(now, flights);
      } catch (err) {
        s.crew.landing.delete(mission.id);
        return error(`Could not land: ${errorText(err)}`);
      }
      if (!landed.landed) s.crew.landing.delete(mission.id);
      if (!landed.landed) {
        // The board says so too: the reason is often something only the user can clear.
        await s.missions.update(mission.id, (r) => ({
          ...r,
          landRefused: landed.reason.slice(0, 2000),
        }));
        await s.missions.log(mission.id, {
          kind: 'landing',
          text: `Not landed yet: ${landed.reason}`,
        });
        return error(landed.reason);
      }
      try {
        await s.missions.update(mission.id, ({ landRefused: _cleared, ...r }) => ({
          ...r,
          landedAt: Date.now(),
        }));
      } finally {
        s.crew.landing.delete(mission.id);
      }
      const commits =
        landed.how === 'already'
          ? `everything (it was already on ${landed.base}, from a landing that was cut short)`
          : `${landed.commits} commit${landed.commits === 1 ? '' : 's'}`;
      const where = landed.how === 'already' ? '' : ` on ${landed.base}`;
      await s.missions.log(mission.id, {
        kind: 'landing',
        text: `Landed ${commits}${where}${summary ? `: ${summary}` : '.'}`,
      });
      return ok(
        `Landed ${commits}${where}. Tell the user it is done, in a few lines, and what is left for them (step 7 of your brief). FlightDirector now stops the members and removes their worktrees and branches. You stay here for the user: the planned work is over, so start nothing on your own, and no members. ${AFTER_LANDING} Make such changes on ${landed.base} in the folder where it is checked out, not in this worktree: your branch has landed, and your worktree and branch are removed when your session ends.`,
      );
    }

    case 'log': {
      const text = input('log').text;
      if (!text) return error('log needs text.');
      await s.missions.log(mission.id, { kind: 'director', text });
      return ok('Logged.');
    }

    default:
      return error(`Unknown tool: ${tool}`);
  }
}

/**
 * crew_status: every plan member, running or not, with what git and the hooks know about it,
 * and the notes posted since the last call.
 */
async function crewStatus(
  s: DirectorServices,
  mission: MissionRecord,
  flights: readonly FlightInfo[],
  me: FlightInfo,
) {
  const { members } = missionFlights(mission.id, flights);
  // Read before git is asked anything, so two calls at once never list a note twice.
  s.crew.forgetGone((id) => s.missions.get(id) !== undefined);
  const posted = s.notes.read(mission.id, s.crew.notesSeen.get(mission.id) ?? 0);
  const newest = posted.at(-1);
  if (newest) s.crew.notesSeen.set(mission.id, newest.id);
  const overlaps = constellationOverlaps(flights);
  const landing = landingBranch(mission.name);
  const nameOf = (id: string | null) =>
    id === null ? landing : memberLabel(flights.find((f) => f.id === id) ?? ({ id } as FlightInfo));
  const count = async (cwd: string, args: string[], lines: boolean) => {
    try {
      const out = (await s.runGit(cwd, args)).trim();
      return lines ? out.split('\n').filter(Boolean).length : Number(out) || 0;
    } catch {
      return null;
    }
  };
  const plan: MissionPlanType['members'] = mission.plan?.members ?? [];
  const rows = await Promise.all(
    plan.map(async (m) => {
      const f = members.filter((x) => sameMemberName(memberLabel(x), m.name)).at(-1);
      const branch = memberBranch(mission.name, m.name);
      const commits = await count(
        mission.repo,
        ['rev-list', '--count', `${landing}..${branch}`],
        false,
      );
      const running = f && settingUp(f, commits ?? 0) ? 'setting up' : f?.status;
      return {
        name: m.name,
        task: m.task,
        owns: mission.owners.filter((o) => sameMemberName(o.member, m.name)).map((o) => o.path),
        status: f ? (f.exit ? (f.stopped ? 'stopped' : 'exited') : running) : 'not started',
        branch,
        commitsNotInYourBranch: commits,
        uncommittedFiles:
          f?.worktree && !f.worktreeRemoved
            ? await count(f.worktree.path, ['status', '--porcelain'], true)
            : null,
        filesEdited: f?.touched ?? [],
        alsoEditedByOthers: f
          ? (overlaps.get(f.id) ?? []).map((o) => ({ file: o.file, by: o.with.map(nameOf) }))
          : [],
        wouldConflictIfMerged: f
          ? (f.conflicts ?? []).map((c) => ({ with: nameOf(c.with), files: c.files }))
          : [],
        lastMessage: f?.summary ?? null,
      };
    }),
  );
  return {
    mission: mission.name,
    goal: mission.goal,
    yourBranch: landing,
    base: mission.base,
    planApproved: mission.approved,
    members: rows,
    // The Director's own notes are left out; read_notes has every note.
    notesSinceLastCall: posted
      .filter((n) => n.from !== me.id)
      .map((n) => ({ from: n.name, text: n.text, at: new Date(n.at).toISOString() })),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Whether a landed mission's Director is still around: running, or stopped by Quit and waiting
 * in the resume banner. Either way its worktree and landing branch stay.
 */
function directorStays(s: DirectorServices, mission: MissionRecord): boolean {
  if (mission.landedAt === null) return false;
  const its = (x: Pick<FlightRecord, 'constellation' | 'role'>) =>
    x.constellation?.id === mission.id && x.role === 'director';
  return s.registry.list().some((f) => its(f) && live(f)) || s.resumable().some(its);
}

/**
 * Cleans up after a mission that is over (landed, or abandoned): stops its members, removes the
 * mission's worktrees (any with uncommitted changes is kept), and deletes its branches that are
 * merged, then logs what was done and kept. A landed mission's Director stays as long as its
 * session runs or is offered for resume, with its worktree and branch, so the user can still talk
 * to it; those go on a later pass, once it has ended or its offer was dismissed. Resolves to
 * whether cleanup is finished: false while the Director stays, or something could not be removed
 * yet and is worth another try.
 */
export async function cleanupMission(s: DirectorServices, missionId: string): Promise<boolean> {
  const mission = s.missions.get(missionId);
  if (!mission || !missionEnded(mission)) return true;
  const mine = () => s.registry.list().filter((f) => f.constellation?.id === missionId);
  const keepsDirector = mission.landedAt !== null;
  const going = () => mine().filter((f) => live(f) && !(keepsDirector && f.role === 'director'));
  for (const f of going()) s.registry.stop(f.id);
  for (let i = 0; i < 50 && going().length > 0; i++) await sleep(200);
  const directorRuns = directorStays(s, mission);
  // Every member the plan names or that ever started. Git says which worktrees are theirs: a
  // member's row may have been closed, and after a restart no flight is on the board at all.
  const landing = landingBranch(mission.name);
  // And every member branch git has for it: a member of a replaced plan whose row was closed is in
  // neither list (#370). Its branch name ends in the member's slug, which names the same branch.
  const prefix = landing.replace(/landing$/, '');
  const fromGit = await s.worktrees.branches(mission.repo, prefix).catch(() => [] as string[]);
  const members = [
    ...new Set([
      ...(mission.plan?.members.map((m) => m.name) ?? []),
      ...missionFlights(missionId, mine()).members.map(memberLabel),
      ...fromGit.filter((b) => b !== landing).map((b) => b.slice(prefix.length)),
    ]),
  ];
  const branches = new Set([landing, ...members.map((n) => memberBranch(mission.name, n))]);
  const removed: string[] = [];
  const kept: string[] = [];
  // Worth another try later: a flight still ending, a folder still held open.
  let retry = false;
  const { worktreeRoot } = await s.settings.get().catch(() => ({ worktreeRoot: undefined }));
  const worktrees = await s.worktrees.onBranches(mission.repo, branches).catch((err: unknown) => {
    kept.push(`the worktrees (${errorText(err)})`);
    retry = true;
    return [];
  });
  for (const w of worktrees) {
    if (directorRuns && w.branch === landing) continue;
    const flights = mine().filter((f) => f.worktree && samePath(f.worktree.path, w.path));
    const name = flights[0] ? memberLabel(flights[0]) : w.branch;
    if (flights.some(live)) {
      kept.push(`${name}'s worktree (its flight is still running)`);
      retry = true;
      continue;
    }
    try {
      const changes = await s.worktrees.changes(w);
      if (changes > 0) {
        kept.push(`${name}'s worktree (${changes} uncommitted file${changes === 1 ? '' : 's'})`);
        continue;
      }
      await s.worktrees.removeAll({ repo: mission.repo, path: w.path }, worktreeRoot);
      for (const f of flights) s.registry.clearWorktree(f.id);
      removed.push(name);
    } catch (err) {
      kept.push(`${name}'s worktree (${errorText(err)})`);
      retry = true;
    }
  }
  const deleted = await s.landing
    .deleteBranches(mission, members, !directorRuns)
    .catch((err: unknown) => ({
      deleted: [] as string[],
      kept: [`the branches (${errorText(err)})`],
    }));
  kept.push(...deleted.kept);
  const finished = !directorRuns && !retry;
  if (finished) {
    await s.missions
      .update(missionId, (r) => ({ ...r, cleanedAt: Date.now() }))
      .catch((err: unknown) => console.error('daemon: could not save a mission:', err));
  }
  // A pass that changed nothing and is not the last says nothing.
  if (removed.length + deleted.deleted.length > 0 || finished) {
    await s.missions.log(missionId, {
      kind: 'landing',
      text: `Cleaned up${directorRuns ? ' the crew' : ''}: removed ${removed.length} worktree${removed.length === 1 ? '' : 's'} and deleted ${deleted.deleted.length} branch${deleted.deleted.length === 1 ? '' : 'es'}.${kept.length ? ` Kept: ${kept.join('; ')}.` : ''}${directorRuns ? ' The Flight Director stays so you can talk to it; its worktree and branch go when its session ends.' : ''}`,
    });
  }
  return finished;
}

/** How often cleanup is tried again when something could not be removed, and how long between. */
export const CLEANUP_RETRIES = 5;
export const CLEANUP_RETRY_MS = 15_000;

/**
 * Cleans up a mission as soon as it lands or is abandoned (`cleanup` on the returned object),
 * again when a landed mission's Director ends, a few more times when something could not be
 * removed yet, and at daemon start for a mission that ended but was not cleaned up.
 */
export function wireMissionCleanup(
  s: DirectorServices,
  retryMs = CLEANUP_RETRY_MS,
): {
  cleanup: (missionId: string) => Promise<void>;
  /** A pass over every mission that is over and not yet cleaned up. */
  cleanupEnded: () => void;
} {
  const running = new Map<string, Promise<void>>();
  const tries = new Map<string, number>();
  const run = (missionId: string): Promise<void> => {
    const already = running.get(missionId);
    if (already) return already;
    const pass = cleanupMission(s, missionId)
      .then((finished) => {
        running.delete(missionId);
        const mission = s.missions.get(missionId);
        const n = (tries.get(missionId) ?? 0) + 1;
        if (finished || !mission) {
          tries.delete(missionId);
        } else if (!directorStays(s, mission) && n <= CLEANUP_RETRIES) {
          // Something was still held open; it is usually free moments later.
          tries.set(missionId, n);
          setTimeout(() => void run(missionId), retryMs).unref();
        }
      })
      .catch((err: unknown) => {
        running.delete(missionId);
        console.error('daemon: mission cleanup failed:', err);
      });
    running.set(missionId, pass);
    return pass;
  };
  // The land tool saves landedAt before it logs the landing: the record says it landed, whatever
  // the line's wording (#326).
  s.missions.onLog((missionId, entry) => {
    if (entry.kind === 'landing' && s.missions.get(missionId)?.landedAt != null)
      void run(missionId);
  });
  // A landed mission's Director has ended: the rest can go.
  const directorRan = new Map<string, boolean>();
  s.registry.onChange(() => {
    const flights = s.registry.list();
    for (const m of s.missions.list()) {
      if (m.landedAt === null || m.cleanedAt !== undefined) continue;
      const runs = flights.some(
        (f) => f.constellation?.id === m.id && f.role === 'director' && live(f),
      );
      if (directorRan.get(m.id) && !runs) {
        tries.delete(m.id);
        void run(m.id);
      }
      directorRan.set(m.id, runs);
    }
  });
  const cleanupEnded = () => {
    for (const m of s.missions.list()) {
      if (missionEnded(m) && m.cleanedAt === undefined) void run(m.id);
    }
  };
  cleanupEnded();
  return { cleanup: run, cleanupEnded };
}

/**
 * Abandon a mission that has not landed: it is marked abandoned, its Director and members are
 * stopped, and cleanup removes its clean worktrees and its merged branches. Work that was never
 * merged stays on its branch, which is kept and named in the log.
 */
export async function abandonMission(
  s: DirectorServices,
  missionId: string,
  cleanup: (missionId: string) => Promise<void>,
  /** Who abandoned it, for its log: the user, or the Assistant for them in Full. */
  who = 'You',
): Promise<void> {
  const mission = s.missions.get(missionId);
  if (!mission) throw new MissionConflict(`unknown mission ${missionId}`);
  if (mission.landedAt !== null) throw new MissionConflict('This mission has already landed.');
  if (s.crew.landing.has(missionId)) {
    throw new MissionConflict(
      'The Flight Director is landing this mission right now. Try again in a moment.',
    );
  }
  if (mission.abandonedAt === undefined) {
    await s.missions.update(missionId, (r) => ({ ...r, abandonedAt: Date.now() }));
    await s.missions.log(missionId, {
      kind: 'mission',
      text: `${who} abandoned the mission. Its flights are stopped; work that was never merged stays on its branch.`,
    });
  }
  await cleanup(missionId);
}

/** How much of a member's last message the Director is typed when its turn ends, in characters. */
export const MAX_TURN_REPORT = 4000;
/** How much of it the mission log line the user sees carries. */
export const MAX_LOGGED_REPORT = 300;
/** How much of it is kept for member_report. */
export const MAX_KEPT_REPORT = 100_000;

/** Each member flight's last message, by flight id, kept in memory for member_report. */
export type MemberReports = Map<string, string>;

/**
 * A member's last message as the Director is typed it: on one line, at most `max` characters,
 * and when it is cut, how much is missing and where to read it all.
 */
export function turnReport(message: string, member: string, max = MAX_TURN_REPORT): string {
  const line = message.trim().replace(/\s+/g, ' ');
  if (line.length <= max) return line;
  return `${line.slice(0, max)} [cut here: ${line.length - max} more characters; member_report("${member}") returns it all]`;
}

/**
 * Tells a mission's Director what happens to its crew: a member finishing a turn (with its last
 * message, cut only when it is very long), or ending (exited, stopped, or crashed).
 */
export function wireDirectorNotes(
  registry: FlightRegistry,
  missions: MissionService,
  inbox: DirectorInbox,
  outbox: MemberOutbox,
  reports: MemberReports,
): void {
  const ended = new Set<string>();
  registry.onChange(() => {
    const flights = registry.list();
    // A closed flight's report goes with it.
    for (const id of reports.keys()) {
      if (!flights.some((f) => f.id === id)) reports.delete(id);
    }
    for (const f of flights) {
      const missionId = f.constellation?.id;
      if (!f.exit || ended.has(f.id) || f.role === 'director' || !missionId) continue;
      ended.add(f.id);
      // A landed mission's crew is stopped by its cleanup, which logs that itself.
      const mission = missions.get(missionId);
      if (!mission || missionEnded(mission)) continue;
      const how = f.stopped ? 'was stopped' : `exited (code ${f.exit.exitCode})`;
      inbox.tell(missionId, `${memberLabel(f)} ${how}.`);
      void missions.log(missionId, { kind: 'member', member: memberLabel(f), text: `It ${how}.` });
    }
  });
  // A member's turn that ended on an API error (a usage limit, an outage) sends StopFailure, not
  // Stop: the Director hears why, so the crew does not seem to stall for no reason (#300).
  registry.onHook((flightId: string, payload: HookPayload) => {
    if (payload.hook_event_name !== 'StopFailure') return;
    const f = registry.find(flightId);
    const missionId = f?.constellation?.id;
    if (!f || f.role === 'director' || !missionId || !missions.get(missionId)) return;
    const why = turnErrorText(payload.error, payload.error_details);
    inbox.tell(
      missionId,
      `${memberLabel(f)}'s turn ended on an API error, not finished: ${why}. It is waiting; send_member it again when the error has passed.`,
    );
    void missions.log(missionId, {
      kind: 'member',
      member: memberLabel(f),
      text: `Its turn ended on an API error: ${why}`,
    });
  });
  registry.onHook((flightId: string, payload: HookPayload) => {
    if (payload.hook_event_name !== 'Stop') return;
    const f = registry.find(flightId);
    const missionId = f?.constellation?.id;
    if (!f || f.role === 'director' || !missionId || !missions.get(missionId)) return;
    const message = payload.last_assistant_message?.trim() ?? '';
    if (message) reports.set(f.id, message.slice(0, MAX_KEPT_REPORT));
    const said = turnReport(message, memberLabel(f));
    const short = message.replace(/\s+/g, ' ').slice(0, MAX_LOGGED_REPORT);
    // A note held for it is typed first (once this Stop has made it done), so the Director
    // hears of the turn knowing the member is already on the next one.
    outbox.after(f.id, (typed) => {
      const then = typed
        ? ' and was then given the note held for it, so it is working again'
        : outbox.held(f.id) !== undefined
          ? ' (the note held for it is not typed yet)'
          : '';
      inbox.tell(missionId, `${memberLabel(f)} finished a turn${then}${said ? `: ${said}` : '.'}`);
    });
    void missions.log(missionId, {
      kind: 'member',
      member: memberLabel(f),
      text: `Finished a turn${short ? `: ${short}` : '.'}`,
    });
  });
}
