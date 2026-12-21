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
  landingBranch,
  MAX_CHECK_SUMMARY,
  MissionPlan,
  type MissionPlan as MissionPlanType,
  memberBranch,
  memberBrief,
  memberKey,
  memberLabel,
  type NotCopied,
  OwnedPath,
  ownedKey,
  planOwners,
  planProblem,
  sameMemberName,
  settingUp,
} from '@fd/shared';
import { z } from 'zod';
import { commandStart } from './assistant-limits.js';
import type { NoteBoard } from './board.js';
import { MAX_HELD_NOTE, type MemberOutbox } from './director-mail.js';
import type { CreateOptions, FlightRegistry } from './flights.js';
import type { RunGit } from './git.js';
import type { LandingService } from './landing.js';
import type { SettingsStore } from './layouts.js';
import { type ToolResult, toolArguments } from './mcp-tools.js';
import type { MemberReports } from './member-reports.js';
import {
  MAX_OWNERS,
  type MissionRecord,
  type MissionService,
  missionEnded,
  missionFlights,
  missionPaused,
} from './missions.js';
import type { RefusedEdits } from './ownership.js';
import {
  copyFilesFor,
  defaultsFor,
  type RepoDefaultsStore,
  worktreeRootFor,
} from './repo-defaults.js';
import { startInWorktree, type WorktreeService } from './worktrees.js';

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
      'Send a running member a follow-up prompt. Typed at once into a member waiting for its next prompt (idle, done, scheduled, paused, or in background with only shells running). For one that is working, or in background with other work (a subagent, for example), it is held and typed when its turn ends, and the answer says so; a second note for the same member joins the first. A note may not start with /, !, or #, which Claude Code reads as a command.',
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
    name: 'record_check',
    description:
      "Record that you checked your branch as it is now: commit is its tip (the full sha, or at least 7 characters of it, from git rev-parse HEAD), and summary says what you ran and what it showed. Only your branch's current tip is accepted. When the user asked for a recorded check, land is refused until one is recorded for the commit it lands.",
    inputSchema: {
      type: 'object',
      properties: { commit: { type: 'string' }, summary: { type: 'string' } },
      required: ['commit', 'summary'],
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
  record_check: z.object({ commit: z.string().trim(), summary: z.string().trim() }),
  log: z.object({ text: z.string().trim() }),
} satisfies Record<(typeof DIRECTOR_TOOLS)[number]['name'], z.ZodType>;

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
  /** The user's defaults for each repo (Settings, Repos, #511): its worktree folder; none when omitted. */
  repoDefaults?: RepoDefaultsStore | undefined;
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

const live = (f: FlightInfo) => f.exit === null;

/** The Director tools a paused mission refuses (#510). */
const PAUSED_REFUSES: readonly string[] = ['start_member', 'send_member', 'land'];

/** Why a tool is refused while the user has the mission paused. */
export function pausedReason(tool: string): string {
  return `The user paused this mission, so ${tool} is refused. Wait: FlightDirector tells you here when they resume it. Meanwhile you may read (crew_status, member_report), log, and answer the user.`;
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
  const worktreeRoot = await worktreeRootFor(s, mission.repo);
  // Whether the worktree was made (or found), so a failure says which step failed.
  let inWorktree = false;
  let notCopied: NotCopied[] = [];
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
        copyFiles: (repo) => copyFilesFor(s, repo),
      },
      async (made) => {
        notCopied = made.notCopied;
        const setup = made.created ? (await defaultsFor(s, mission.repo)).setup : undefined;
        inWorktree = true;
        // The checkout can take minutes: the user may have abandoned the mission, or the Director
        // landed it or proposed a new plan, meanwhile. Check again, with nothing awaited before
        // the create.
        const now = s.missions.get(mission.id);
        if (!now) throw new MemberRefused('This mission no longer exists.');
        if (missionEnded(now)) throw new MemberRefused('This mission is over.');
        if (missionPaused(now)) throw new MemberRefused(pausedReason('start_member'));
        if (!now.plan || !now.approved) {
          throw new MemberRefused(
            'The plan changed while the worktree was made and is not approved yet.',
          );
        }
        // As the plan has it now: a new plan may keep the name with another task or files (#373).
        const current = now.plan.members.find((m) => sameMemberName(m.name, member.name));
        if (!current) throw new MemberRefused(`${member.name} is no longer in the approved plan.`);
        // The user may have resumed this member, or others may have started, meanwhile (#501).
        const flights = s.registry.list();
        if (memberFlight(now, flights, current.name)) {
          throw new MemberRefused(`${current.name} is already running.`);
        }
        const running = missionFlights(now.id, flights).members.filter(live).length;
        if (running >= now.cap) {
          throw new MemberRefused(
            `${running} members are running, the most this mission allows. Stop one first.`,
          );
        }
        // Branched from the Director's branch, which is also what its conflicts and branch
        // changes are measured against (the worktree's base).
        return s.create(made.cwd, {
          name: current.name,
          args: now.args,
          worktree: made.worktree,
          constellation: { id: now.id, name: now.name },
          task: current.task,
          prompt: memberBrief({ ...now, setup }, current),
          notCopied,
          ...(setup ? { settingUp: true } : {}),
        });
      },
      // A member's new branch stays when it does not start: the daemon deletes a mission's
      // branches only once it has landed or been abandoned, or its Director failed to start.
    );
  } catch (err) {
    const why = !inWorktree
      ? `Could not make ${member.name}'s worktree: ${errorText(err)}`
      : err instanceof MemberRefused
        ? `${member.name} was not started: ${err.message}`
        : `Could not start ${member.name}: ${errorText(err)}`;
    // The mission's log says so as well as the Director: the user reads it there (#465).
    await s.missions
      .log(mission.id, { kind: 'member', member: member.name, text: why })
      .catch(() => {});
    return error(why);
  }
  const branch = started.worktree?.branch ?? memberBranch(mission.name, member.name);
  await s.missions.log(mission.id, {
    kind: 'member',
    member: member.name,
    text: `Started on ${branch}.`,
  });
  return ok(
    `${member.name} started on ${branch}. FlightDirector will tell you here when it finishes a turn.${
      notCopied.length
        ? ` Not copied into its worktree: ${notCopied.map((n) => `${n.path} (${n.why})`).join(', ')}.`
        : ''
    }`,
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
  // Paused by the user (#510): nothing new starts, is sent, or lands until they resume it. Reading,
  // planning, ownership, the log, and stop_member (which only takes work away) go on.
  if (missionPaused(mission) && PAUSED_REFUSES.includes(tool)) return error(pausedReason(tool));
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
      // The revision answers any changes asked for; one that replaces an approved plan says so.
      const replaced = mission.approved;
      await s.missions.update(mission.id, (r) => {
        const { changesAskedAt: _answered, changes: _asked, ...rest } = r;
        return {
          ...rest,
          plan: parsed.data,
          approved: false,
          ...(r.approved || r.reapprove ? { reapprove: true } : {}),
          owners: planOwners(parsed.data),
        };
      });
      await s.missions.log(mission.id, {
        kind: 'plan',
        text: `Plan proposed: ${parsed.data.members.map((m) => m.name).join(', ')}${parsed.data.summary ? `. ${parsed.data.summary}` : ''}`,
      });
      return ok(
        `${replaced ? 'This replaces the plan the user had approved, so they must approve this one: start_member waits for it. ' : ''}The plan is shown to the user. Tell them about it briefly and wait: FlightDirector tells you here when they approve it or ask for changes, and start_member works only after approval.`,
      );
    }

    case 'start_member': {
      const name = input('start_member').name;
      // A landed mission is over: its crew is stopped and its worktrees and branches removed.
      if (mission.landedAt !== null) return error('This mission has already landed.');
      if (!mission.plan || !mission.approved) {
        return error(
          mission.reapprove
            ? 'The plan changed after the user approved it, so they must approve the new plan in the app first. Wait for them.'
            : 'The plan is not approved yet. Wait for the user to approve it in the app.',
        );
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
      // A member whose flight exists is counted with the live ones, not again as being started:
      // its start has not returned yet, but its flight is already in the list (#612).
      const starting = [...pending].filter((k) => !memberFlight(mission, flights, k)).length;
      const running = missionFlights(mission.id, flights).members.filter(live).length + starting;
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
        // As the record is now: it may have changed while the worktree was made (#501).
        if (!result.isError && s.missions.get(mission.id)?.leftOut?.includes(branch)) {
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
      // Typed as if the user had: one Claude Code reads as a command (a `!` shell line runs with no
      // permission prompt) would act for the user, which only the user does.
      const command = commandStart(text);
      if (command) {
        return error(
          `A note to a member may not start with ${command}: Claude Code would read it as a command, not as a prompt.`,
        );
      }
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
      if (missionPaused(now)) return error(pausedReason('land'));
      let landed: Awaited<ReturnType<LandingService['land']>>;
      s.crew.landing.add(mission.id);
      try {
        // The tip is recorded before git moves the base, so a landing Quit cuts short is known
        // as done at the next land, even with no member commits (#617).
        landed = await s.landing.land(now, flights, async (tip) => {
          await s.missions.update(mission.id, (r) => ({ ...r, landingTip: tip }));
        });
      } catch (err) {
        s.crew.landing.delete(mission.id);
        // The daemon's own git failed (a lock, a timeout, a checkout it cannot read): said on the
        // board and in the mission log, as a refusal is, not only to the Director (#589).
        const reason = `Could not land: ${errorText(err)}`;
        console.error(`daemon: landing mission ${mission.id} failed:`, err);
        await s.missions
          .update(mission.id, (r) => ({ ...r, landRefused: reason.slice(0, 2000) }))
          .catch(() => {});
        await s.missions.log(mission.id, { kind: 'landing', text: reason }).catch(() => {});
        return error(reason);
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

    case 'record_check': {
      const { commit, summary } = input('record_check');
      if (!summary)
        return error('record_check needs a summary of what you ran and what it showed.');
      const landing = landingBranch(mission.name);
      // A fixed read-only query of the branch's tip: the commit named is only compared with it.
      const tip = await s.landing.landingTip(mission);
      if (!tip) return error(`Your branch ${landing} is missing.`);
      const given = commit.toLowerCase();
      if (!/^[0-9a-f]{7,64}$/.test(given) || !tip.startsWith(given)) {
        return error(
          `${commit || 'That'} is not the tip of your branch: ${landing} is at ${tip}. Check that commit, then record it (the full sha, or at least its first 7 characters).`,
        );
      }
      const check = { commit: tip, summary: summary.slice(0, MAX_CHECK_SUMMARY), at: Date.now() };
      await s.missions.update(mission.id, (r) => ({ ...r, check }));
      await s.missions.log(mission.id, {
        kind: 'landing',
        text: `Check recorded for ${tip.slice(0, 7)}: ${check.summary}`,
      });
      const cut =
        summary.length > MAX_CHECK_SUMMARY
          ? ` (summary cut to ${MAX_CHECK_SUMMARY} characters)`
          : '';
      return ok(
        `Recorded your check of ${tip.slice(0, 7)}${cut}. It counts for landing only while your branch is at this commit: after a new commit, check and record again.`,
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
