// Flight Director missions (docs/SPEC.md, Flight Director): each mission's record (goal, plan,
// approval, ownership), kept in missions.json, and its log, one JSON line per event in
// missions/<id>.jsonl. Which flights are its Director and members is never stored: it is read
// from the flights themselves (their constellation and role), so a resumed Director or member is
// picked up without bookkeeping.
import { appendFile, mkdir, open, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  BranchName,
  ClaudeArgs,
  type CreateMissionRequest,
  type FlightInfo,
  flagValue,
  MAX_MEMBER_CAP,
  MAX_MISSION_CARDS,
  MissionCheck,
  type MissionInfo,
  MissionLogEntry,
  type MissionPhase,
  MissionPlan,
  memberKey,
  memberLabel,
  OwnedPath,
  type PermissionCard,
  type RepoMissionDefaults,
} from '@fd/shared';
import { z } from 'zod';
import type { ReadText } from './json-file.js';
import { JsonStore } from './layouts.js';
import { guarded } from './listeners.js';
import { MAX_RULES, PermissionRule, salvageRules } from './permissions.js';
import { trace } from './trace.js';

/** The most owned paths a mission keeps: every member of the largest plan with a full list. */
export const MAX_OWNERS = 2400;

/** What the daemon keeps about a mission. */
export const MissionRecord = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(80),
  goal: z.string().min(1).max(8000),
  repo: z.string().min(1).max(1024),
  base: BranchName,
  /** Permission mode and model, for the Director and every member. */
  args: ClaudeArgs,
  cap: z.number().int().min(1).max(MAX_MEMBER_CAP),
  testCommand: z.string().max(500).optional(),
  instructions: z.string().max(4000).optional(),
  plan: MissionPlan.nullable(),
  /** The user wrote the crew when starting it (the Director did not plan it), for a mission like it. */
  crewWritten: z.boolean().optional(),
  approved: z.boolean(),
  /**
   * When the user asked for changes to the plan, until the Director proposes the changed one: the
   * plan as it is waits for its revision and is not approved meanwhile (#556).
   */
  changesAskedAt: z.number().optional(),
  /**
   * What was asked for, kept until the Director proposes again: the note to it is held in memory,
   * so a restart before it reached the Director tells it again (#575).
   */
  changes: z.string().max(4000).optional(),
  /** The Director replaced a plan the user had approved: the new one needs approving again. */
  reapprove: z.boolean().optional(),
  owners: z.array(z.object({ path: OwnedPath, member: z.string().min(1).max(80) })).max(MAX_OWNERS),
  createdAt: z.number(),
  landedAt: z.number().nullable(),
  /** When its worktrees and branches were cleaned up after it ended; unset until then. */
  cleanedAt: z.number().optional(),
  /**
   * Folders of its worktrees that cleanup could not delete after git had dropped its record of
   * them (a file still held): git no longer lists them, so later passes find them here (#559).
   */
  leftovers: z.array(z.string().max(1024)).max(200).optional(),
  /** When the user abandoned it (it never landed). */
  abandonedAt: z.number().optional(),
  /** Why the last `land` was refused, until one succeeds. */
  landRefused: z.string().max(2000).optional(),
  /**
   * The commit a `land` was about to move the base to, written before git is asked: a landing
   * cut short by Quit is known as done once the base is at it, crew commits or none (#617).
   */
  landingTip: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  /** The member flights (ids) the Director stopped with stop_member: landing may leave them out. */
  directorStopped: z.array(z.string().max(80)).max(200).optional(),
  /**
   * The branches of members the Director stopped with stop_member and has not started again: by
   * branch, so landing still leaves them out once their rows are closed or after a restart (#370).
   */
  leftOut: z.array(z.string().max(300)).max(200).optional(),
  /**
   * The user's "Allow like this" answers (step 4), so a daemon restart does not ask again. Only
   * the permission answer route adds one; they go when the mission ends.
   */
  rules: z.array(PermissionRule).max(MAX_RULES).optional(),
  /**
   * When the user paused it (#510): its Director may not start, steer, or land, and FlightDirector
   * holds its notes to the Director, until the user resumes it. Unset while it is not paused.
   */
  pausedAt: z.number().optional(),
  /** Land only once a check of the landing branch's tip is recorded (#510); set at start. */
  requireCheck: z.boolean().optional(),
  /** The last check the Director recorded with record_check (#510). */
  check: MissionCheck.optional(),
});
export type MissionRecord = z.infer<typeof MissionRecord>;

const MissionRecords = z.array(MissionRecord).max(500);

/**
 * A saved mission that can be kept, or null. One whose rules do not pass keeps only the rules
 * that pass by themselves (`salvageRules`), never the mission's other rules as written. Then an
 * optional field that does not pass on its own (a check, its leftovers, when it paused) is left
 * out, and the mission kept: its record is what its cleanup and its flights' resume go by, so
 * losing it all for one field would leave its worktrees and branches for good (#587). A required
 * field that does not pass still drops it.
 */
export function salvageRecord(json: unknown): MissionRecord | null {
  const whole = MissionRecord.safeParse(json);
  if (whole.success) return whole.data;
  if (typeof json !== 'object' || json === null) return null;
  const { rules, ...rest } = json as Record<string, unknown>;
  const kept = salvageRules(rules);
  const withRules = { ...rest, ...(kept.length ? { rules: kept } : {}) };
  const parsed = MissionRecord.safeParse(withRules);
  if (parsed.success) return parsed.data;
  const shape: Record<string, z.ZodType> = MissionRecord.shape;
  const fields = Object.entries(withRules).filter(([key, value]) => {
    const field = shape[key];
    if (!field) return false;
    const optional = field.safeParse(undefined).success;
    return !optional || field.safeParse(value).success;
  });
  const trimmed = MissionRecord.safeParse(Object.fromEntries(fields));
  return trimmed.success ? trimmed.data : null;
}

/** A flight that is still running. */
const live = (f: FlightInfo) => f.exit === null;

/** The flights of a mission: its Director (the live one, else the newest) and its members. */
export function missionFlights(
  id: string,
  flights: readonly FlightInfo[],
): { director: FlightInfo | null; members: FlightInfo[] } {
  const mine = flights.filter((f) => f.constellation?.id === id);
  const directors = mine.filter((f) => f.role === 'director');
  return {
    director: directors.find(live) ?? directors.at(-1) ?? null,
    members: mine.filter((f) => f.role !== 'director'),
  };
}

/** Whether a mission is over: landed, or abandoned by the user. */
export const missionEnded = (r: MissionRecord): boolean =>
  r.landedAt !== null || r.abandonedAt !== undefined;

/** Whether the user has paused a mission that is not over (#510). */
export const missionPaused = (r: MissionRecord): boolean =>
  r.pausedAt !== undefined && !missionEnded(r);

/** The "Allow like this" rules in force for a mission: none once it is over. */
export const missionRules = (r: MissionRecord): PermissionRule[] =>
  missionEnded(r) ? [] : (r.rules ?? []);

/** A record as it is saved: a mission that is over keeps no rules. */
function withoutEndedRules(r: MissionRecord): MissionRecord {
  if (!missionEnded(r) || r.rules === undefined) return r;
  const { rules: _dropped, ...rest } = r;
  return rest;
}

/**
 * Where a mission is: landed once landed; abandoned once the user gave it up; stopped when its Director has ended without landing;
 * otherwise planning (no plan), approval (a plan waits), working (a member is busy), or
 * integrating (members started and none busy: the Director merges and tests).
 */
export function missionPhase(r: MissionRecord, flights: readonly FlightInfo[]): MissionPhase {
  if (r.landedAt !== null) return 'landed';
  if (r.abandonedAt !== undefined) return 'abandoned';
  const { director, members } = missionFlights(r.id, flights);
  if (!director || !live(director)) return 'stopped';
  if (!r.plan) return 'planning';
  if (!r.approved) return 'approval';
  if (members.some(memberBusy) || members.length === 0) return 'working';
  return 'integrating';
}

/**
 * Whether a mission member's work is not finished: its flight runs and is working, starting,
 * waiting on the user, has background work, waits on the usage limit, or was resumed after the
 * last run cut its turn off (#553). The phase and landing both ask this (#612).
 */
export function memberBusy(m: FlightInfo): boolean {
  return (
    live(m) &&
    (m.interrupted === true ||
      m.status === 'working' ||
      m.status === 'starting' ||
      m.status === 'needs-you' ||
      m.status === 'background' ||
      m.status === 'paused')
  );
}

/**
 * Why the user may not remove a mission from history (#444), or null when they may: only one
 * that has ended (landed, abandoned, or stopped), has no flight still running or offered for
 * resume, and whose cleanup has finished. Cleanup goes by the record, so once it is forgotten
 * nothing would come back for its worktrees and branches (#561).
 */
export function whyKeepMission(
  r: MissionRecord,
  flights: readonly FlightInfo[],
  offers: readonly { constellation?: { id: string } | undefined }[] = [],
): string | null {
  const phase = missionPhase(r, flights);
  if (phase !== 'landed' && phase !== 'abandoned' && phase !== 'stopped') {
    return 'This mission is still running. Abandon it, or wait for it to end, first.';
  }
  if (flights.some((f) => f.constellation?.id === r.id && live(f))) {
    return 'A flight of this mission is still running. Stop it first.';
  }
  if (offers.some((o) => o.constellation?.id === r.id)) {
    return 'A flight of this mission is waiting to be resumed. Resume or dismiss it first.';
  }
  if (missionEnded(r) && r.cleanedAt === undefined) {
    return 'Its cleanup has not finished: a worktree or branch is still to be removed. Try again once its log says it was cleaned up.';
  }
  return null;
}

/**
 * The members started so far, one entry per name: a member stopped and started again has a
 * flight for each start, and the running one (else the newest) stands for it. Listing every
 * flight would pass what MissionInfo.started carries (MAX_MEMBER_CAP * 4) after enough restarts,
 * and the board would then drop every mission.
 */
export function startedMembers(members: readonly FlightInfo[]): MissionInfo['started'] {
  const byName = new Map<string, FlightInfo>();
  for (const m of members) {
    const key = memberKey(memberLabel(m));
    const known = byName.get(key);
    if (!known || live(m) || !live(known)) byName.set(key, m);
  }
  return [...byName.values()]
    .slice(-MAX_MEMBER_CAP * 4)
    .map((m) => ({ name: memberLabel(m), flightId: m.id }));
}

/**
 * What of the flights a mission's MissionInfo is made from (missionFlights, missionPhase, and
 * startedMembers read only these): the same key means the same missions, so a flight push that
 * changes no mission flight's part of it (any flight's tool call, a flight in no mission) need
 * not rebuild and compare every mission (#292).
 */
export function missionFlightsKey(flights: readonly FlightInfo[]): string {
  return flights
    .filter((f) => f.constellation)
    .map((f) =>
      [
        f.id,
        f.constellation?.id,
        f.role ?? '',
        live(f) ? 1 : 0,
        f.status,
        f.name ?? '',
        f.interrupted ? 1 : 0,
      ].join('\t'),
    )
    .join('\n');
}

/** A mission as the board shows it. */
export function missionInfo(
  r: MissionRecord,
  flights: readonly FlightInfo[],
  permissions: readonly PermissionCard[] = [],
): MissionInfo {
  const { director, members } = missionFlights(r.id, flights);
  return {
    id: r.id,
    name: r.name,
    goal: r.goal,
    repo: r.repo,
    base: r.base,
    directorId: director?.id ?? null,
    cap: r.cap,
    phase: missionPhase(r, flights),
    plan: r.plan,
    approved: r.approved,
    started: startedMembers(members),
    owners: r.owners,
    // Oldest first, as many as the message carries: more would make the board drop every mission.
    permissions: permissions.slice(0, MAX_MISSION_CARDS),
    createdAt: r.createdAt,
    landedAt: r.landedAt,
    ...(r.landRefused && r.landedAt === null ? { landRefused: r.landRefused } : {}),
    ...(missionPaused(r) ? { pausedAt: r.pausedAt } : {}),
    ...(r.requireCheck ? { requireCheck: true as const } : {}),
    ...(r.check ? { check: r.check } : {}),
    ...(r.changesAskedAt !== undefined ? { changesAskedAt: r.changesAskedAt } : {}),
    ...(r.reapprove ? { reapprove: true as const } : {}),
  };
}

/**
 * What the newest mission in `repo` used, as the starting values of the next one there. The base
 * branch is left out: an empty one means "what the repo has checked out", which changes.
 */
export function repoMissionDefaults(
  records: readonly MissionRecord[],
  repo: string,
  same: (a: string, b: string) => boolean,
): RepoMissionDefaults {
  const last = records
    .filter((r) => same(r.repo, repo))
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!last) return {};
  const mode = flagValue(last.args, '--permission-mode');
  const model = flagValue(last.args, '--model');
  return {
    ...(mode ? { mode } : {}),
    ...(model ? { model } : {}),
    cap: last.cap,
    ...(last.testCommand ? { testCommand: last.testCommand } : {}),
    ...(last.instructions ? { instructions: last.instructions } : {}),
  };
}

/**
 * What started a mission, to start another like it (#362): its repo, goal, permission mode and
 * model, cap, test command, instructions, whether it required a check (#510), and the plan it
 * ended with. No name and no base: the new
 * one takes its own, as a new mission does. Read only; nothing is started.
 */
export function missionAgain(r: MissionRecord): CreateMissionRequest {
  return {
    repo: r.repo,
    goal: r.goal,
    ...(r.args.length ? { args: r.args } : {}),
    cap: r.cap,
    ...(r.testCommand ? { testCommand: r.testCommand } : {}),
    ...(r.instructions ? { instructions: r.instructions } : {}),
    ...(r.requireCheck ? { requireCheck: true } : {}),
    // Only a crew the user wrote: a mission its Director planned is planned again.
    ...(r.crewWritten && r.plan?.members.length ? { crew: r.plan } : {}),
  };
}

/** Ended missions kept in missions.json; older ones are forgotten when a mission starts. */
export const MAX_ENDED_MISSIONS = 100;

/**
 * The ended missions to forget: those landed, or with no flight on the board, beyond the newest
 * MAX_ENDED_MISSIONS. (The newest stay because a stopped Director can still be resumed.) Only
 * those Remove from history would also take (whyKeepMission): never one whose cleanup has not
 * finished or whose flights wait in the resume banner (`offers`), since cleanup and resume go by
 * the record (#576). Such a one is forgotten later, once it may be.
 */
export function missionsToForget(
  records: readonly MissionRecord[],
  flights: readonly FlightInfo[],
  offers: readonly { constellation?: { id: string } | undefined }[] = [],
  keep = MAX_ENDED_MISSIONS,
): string[] {
  const ended = records.filter(
    (r) => missionEnded(r) || !flights.some((f) => f.constellation?.id === r.id),
  );
  return [...ended]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(keep)
    .filter((r) => whyKeepMission(r, flights, offers) === null)
    .map((r) => r.id);
}

/** Lines kept per mission log read; older ones stay in the file. */
export const MAX_LOG_READ = 2000;

/** The most of a mission's log file one read takes, from its end. */
export const MAX_LOG_BYTES = 4 * 1024 * 1024;

/**
 * The log lines in the end of a log file, oldest first, at most `keep`. `cut` says the text
 * starts part way into the file, so its first line is only the rest of one and is left out.
 * A line that is not a log entry is skipped.
 */
export function parseLogTail(text: string, cut: boolean, keep = MAX_LOG_READ): MissionLogEntry[] {
  const whole = cut ? text.slice(text.indexOf('\n') + 1 || text.length) : text;
  return whole
    .split('\n')
    .filter(Boolean)
    .slice(-keep)
    .flatMap((l) => {
      try {
        const parsed = MissionLogEntry.safeParse(JSON.parse(l));
        return parsed.success ? [parsed.data] : [];
      } catch {
        return [];
      }
    });
}

/** The last `max` bytes of a file as text, and whether that left its start out. */
export async function readTail(file: string, max: number): Promise<{ text: string; cut: boolean }> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - max);
    const bytes = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);
    return { text: bytes.subarray(0, bytesRead).toString('utf8'), cut: start > 0 };
  } finally {
    await handle.close();
  }
}

/** Appends one line to a log file, as fs.appendFile does; a test passes one it can hold or fail. */
export type AppendLine = (file: string, text: string) => Promise<void>;

/**
 * Every mission's record, and its log. Records live in one JSON file (in memory without one);
 * logs are appended to a file per mission.
 */
export class MissionService {
  readonly #store: JsonStore<MissionRecord[]>;
  readonly #logDir: string | null;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  readonly #logListeners = new Set<(missionId: string, entry: MissionLogEntry) => void>();
  readonly #memoryLogs = new Map<string, MissionLogEntry[]>();
  /** The last queued write of each mission's log file, so its lines land in the order logged. */
  readonly #logQueue = new Map<string, Promise<void>>();
  /** Missions forgotten this run: a line logged for one later (a cleanup pass that was already
   * running) is not written, so its deleted log is not made again (#561). */
  readonly #forgotten = new Set<string>();
  readonly #append: AppendLine;
  #records: MissionRecord[] = [];

  /** missions.json is there but could not be read yet, so it must not be saved over. */
  #unread = false;

  constructor(
    file: string | null,
    logDir: string | null,
    now: () => number = Date.now,
    read?: ReadText,
    append: AppendLine = (file, text) => appendFile(file, text, 'utf8'),
  ) {
    this.#append = append;
    this.#store = new JsonStore(
      file,
      MissionRecords,
      [],
      (json) =>
        Array.isArray(json)
          ? json.flatMap((r) => {
              const kept = salvageRecord(r);
              return kept ? [kept] : [];
            })
          : [],
      read,
    );
    this.#logDir = logDir;
    this.#now = now;
  }

  /**
   * Reads the saved missions; call once at startup. A file that exists but cannot be read
   * (another program holds it) starts empty, and is read again before anything is saved.
   */
  async load(): Promise<void> {
    try {
      this.#records = await this.#store.get();
      this.#unread = false;
    } catch (err) {
      console.error('daemon: could not load missions:', err);
      this.#records = [];
      this.#unread = true;
    }
  }

  list(): MissionRecord[] {
    return [...this.#records];
  }

  get(id: string): MissionRecord | undefined {
    return this.#records.find((r) => r.id === id);
  }

  /** Called after any change to a mission's record. */
  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** Called with each new log line, as it is written. */
  onLog(listener: (missionId: string, entry: MissionLogEntry) => void): void {
    this.#logListeners.add(listener);
  }

  async add(record: MissionRecord): Promise<void> {
    this.#records = [...this.#records, MissionRecord.parse(record)];
    await this.#save();
  }

  /**
   * Forgets missions, and deletes each one's own log file (#240): only `<id>.jsonl` in the
   * missions folder, for an id of a record it had. A log that cannot be deleted is reported.
   */
  async remove(ids: readonly string[]): Promise<void> {
    const gone = this.#records.filter((r) => ids.includes(r.id)).map((r) => r.id);
    if (gone.length === 0) return;
    this.#records = this.#records.filter((r) => !gone.includes(r.id));
    for (const id of gone) this.#forgotten.add(id);
    await this.#save();
    for (const id of gone) {
      this.#memoryLogs.delete(id);
      // Lines still being written go first, so none recreates the file after it is deleted.
      for (let w = this.#logQueue.get(id); w; w = this.#logQueue.get(id)) await w;
      if (!this.#logDir || !MissionRecord.shape.id.safeParse(id).success) continue;
      await rm(this.#logFile(id), { force: true }).catch((err: unknown) =>
        console.error(`daemon: could not delete mission log ${id}:`, err),
      );
    }
  }

  /** Changes one mission's record; throws for an unknown id. */
  async update(id: string, change: (r: MissionRecord) => MissionRecord): Promise<MissionRecord> {
    const old = this.get(id);
    if (!old) throw new Error(`unknown mission ${id}`);
    const next = withoutEndedRules(MissionRecord.parse(change(old)));
    this.#records = this.#records.map((r) => (r.id === id ? next : r));
    await this.#save();
    return next;
  }

  /**
   * Adds a line to a mission's log. A log that cannot be written is reported, never thrown.
   * Lines of one mission are written, and told to listeners, in the order they were logged, even
   * when callers do not wait for each other (#386); a line that fails does not hold up the next.
   */
  async log(id: string, entry: Omit<MissionLogEntry, 'at'>): Promise<MissionLogEntry> {
    const line = MissionLogEntry.parse({
      ...entry,
      text: entry.text.slice(0, 4000),
      at: this.#now(),
    });
    // Every line of a mission's own log is a mission event in the detailed trace, so `pnpm logs
    // --mission` shows it from start to cleanup (#466). Its text, which a Director often wrote,
    // as its length unless Include content is on.
    trace.info('missions', line.kind, { missionId: id }, () => ({
      ...(line.member ? { member: line.member } : {}),
      text: line.text,
    }));
    if (this.#forgotten.has(id)) {
      // Forgotten: nothing is kept for it any more.
    } else if (!this.#logDir) {
      this.#memoryLogs.set(id, [...(this.#memoryLogs.get(id) ?? []), line]);
    } else {
      const logDir = this.#logDir;
      const written = (this.#logQueue.get(id) ?? Promise.resolve())
        .then(() => mkdir(logDir, { recursive: true }))
        .then(() => this.#append(this.#logFile(id), `${JSON.stringify(line)}\n`))
        .catch((err: unknown) => console.error(`daemon: could not write mission log ${id}:`, err));
      this.#logQueue.set(id, written);
      await written;
      if (this.#logQueue.get(id) === written) this.#logQueue.delete(id);
    }
    for (const listener of this.#logListeners) guarded(() => listener(id, line), 'a mission log');
    return line;
  }

  /**
   * A mission's log, oldest first: the last MAX_LOG_READ lines, from at most the last
   * MAX_LOG_BYTES of its file. Unreadable lines are skipped. The file is named by the mission's
   * id alone, so anything that is not an id reads as an empty log.
   */
  async readLog(id: string): Promise<MissionLogEntry[]> {
    if (!this.#logDir) return (this.#memoryLogs.get(id) ?? []).slice(-MAX_LOG_READ);
    if (!MissionRecord.shape.id.safeParse(id).success) return [];
    const tail = await readTail(this.#logFile(id), MAX_LOG_BYTES).catch(() => null);
    return tail ? parseLogTail(tail.text, tail.cut) : [];
  }

  /** Resolves once every queued save and log line has been written (daemon shutdown). */
  async settled(): Promise<void> {
    await Promise.all([this.#store.settled(), ...this.#logQueue.values()]);
  }

  #logFile(id: string): string {
    return path.join(this.#logDir as string, `${id}.jsonl`);
  }

  async #save(): Promise<void> {
    for (const listener of this.#listeners) guarded(listener, 'a mission');
    if (this.#unread) {
      // Never save over a file that was not read: read it now, and keep the missions it holds
      // beside the ones started or changed since.
      let saved: MissionRecord[];
      try {
        saved = await this.#store.get();
      } catch (err) {
        console.error('daemon: missions are not being saved, missions.json cannot be read:', err);
        return;
      }
      if (this.#unread) {
        this.#unread = false;
        const known = new Set(this.#records.map((r) => r.id));
        this.#records = [...saved.filter((r) => !known.has(r.id)), ...this.#records];
        for (const listener of this.#listeners) guarded(listener, 'a mission');
      }
    }
    await this.#store
      .put(this.#records)
      .catch((err: unknown) => console.error('daemon: could not save missions:', err));
  }
}
