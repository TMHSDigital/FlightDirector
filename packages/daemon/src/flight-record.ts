// A short record of what each flight did (docs/SPEC.md, Activity record, #517): the commands it
// ran, the files it edited, its turns, and how each permission it asked for was decided. One JSON
// Lines file per flight in the app's data (`activity\<flight id>.jsonl`), appended as hooks
// arrive, with secrets scrubbed before anything is written. Never a prompt, a message of
// Claude's, or a file's contents. Capped per flight, gone when the flight is closed, and off when
// the user turns it off. The app's own page shows a flight's last few lines beside a card that
// waits (#770); no agent reads it: no tool serves it, and the Assistant's guard keeps its edits,
// shell, and reads out of the app's data.
import { appendFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FlightDid, FlightInfo, HookPayload } from '@fd/shared';
import { scrubSecrets } from './diagnostics.js';
import { automatedTurn } from './status.js';

/** The most one flight's record holds; past it, its oldest half goes. */
export const MAX_RECORD_BYTES = 2 * 1024 * 1024;
/** A record left behind (its flight never closed here) goes after this long untouched. */
export const RECORD_KEEP_MS = 14 * 24 * 3600_000;
/** The most of a command, or of what a permission was for, one line keeps. */
const MAX_TEXT = 2000;

/** How many of a flight's last commands and edits a waiting card shows (#770). */
export const DID_LINES = 5;

const SHELLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell']);
const EDITS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** How a permission was decided, as the desk settles it (permissions.ts). */
export interface PermissionOutcome {
  flightId: string;
  tool: string;
  summary: string;
  decision: 'allow' | 'deny' | null;
  how: string;
}

/** One line of a record. */
export type RecordLine =
  | { at: number; kind: 'command'; tool: string; command: string; ok: boolean }
  | { at: number; kind: 'edit'; tool: string; path: string }
  | { at: number; kind: 'turn'; event: 'start' | 'end' | 'error' | 'interrupted'; automated?: true }
  | {
      at: number;
      kind: 'permission';
      tool: string;
      about: string;
      decision: 'allow' | 'deny' | null;
      how: string;
    };

const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}...` : text);

/** What a hook adds to a flight's record, or null. Pure; `scrub` takes the secrets out. */
export function recordLine(
  flight: Pick<FlightInfo, 'cwd' | 'worktree'>,
  payload: HookPayload,
  at: number,
  scrub: (text: string) => string,
): RecordLine | null {
  const event = payload.hook_event_name;
  const tool = payload.tool_name ?? '';
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  if ((event === 'PostToolUse' || event === 'PostToolUseFailure') && SHELLS.has(tool)) {
    if (typeof input.command !== 'string') return null;
    return {
      at,
      kind: 'command',
      tool,
      command: clip(scrub(input.command)),
      ok: event === 'PostToolUse',
    };
  }
  if (event === 'PostToolUse' && EDITS.has(tool)) {
    const file = input.file_path ?? input.notebook_path;
    if (typeof file !== 'string') return null;
    const root = flight.worktree?.path ?? flight.cwd;
    const rel = path.relative(root, file);
    const inside = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
    return { at, kind: 'edit', tool, path: scrub(inside ? rel : file) };
  }
  if (event === 'UserPromptSubmit') {
    return {
      at,
      kind: 'turn',
      event: 'start',
      ...(automatedTurn(payload) ? { automated: true } : {}),
    };
  }
  if (event === 'Stop') return { at, kind: 'turn', event: 'end' };
  if (event === 'StopFailure') return { at, kind: 'turn', event: 'error' };
  if (event === 'Interrupt') return { at, kind: 'turn', event: 'interrupted' };
  return null;
}

/** The last commands and edits in a record's text, oldest first. Pure. */
export function lastDid(text: string, max = DID_LINES): FlightDid['lines'] {
  const did: FlightDid['lines'] = [];
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0 && did.length < max; i--) {
    let line: RecordLine;
    try {
      line = JSON.parse(lines[i] as string) as RecordLine;
    } catch {
      // The end of the file, or a line cut off by a crash.
      continue;
    }
    if (line.kind === 'command') {
      did.push({ at: line.at, tool: line.tool, text: line.command, failed: !line.ok });
    } else if (line.kind === 'edit') {
      did.push({ at: line.at, tool: line.tool, text: line.path, failed: false });
    }
  }
  return did.reverse();
}

export class FlightRecords {
  readonly #dir: string | null;
  readonly #on: () => Promise<boolean>;
  readonly #secrets: () => readonly string[];
  readonly #now: () => number;
  /** Writes of one flight go one after another, so its lines never interleave. */
  readonly #queues = new Map<string, Promise<void>>();

  constructor(opts: {
    dir: string | null;
    /** Whether the user keeps the record (Settings, Logs); read for each line. */
    on: () => Promise<boolean>;
    /** The tokens the daemon knows: its own and every flight's. */
    secrets: () => readonly string[];
    now?: () => number;
  }) {
    this.#dir = opts.dir;
    this.#on = opts.on;
    this.#secrets = opts.secrets;
    this.#now = opts.now ?? Date.now;
  }

  #file(flightId: string): string | null {
    // Only an id of the daemon's own shape names a file.
    if (!this.#dir || !/^[A-Za-z0-9-]{1,64}$/.test(flightId)) return null;
    return path.join(this.#dir, `${flightId}.jsonl`);
  }

  #scrub = (text: string) => scrubSecrets(text, this.#secrets());

  /** A flight's hook, as it arrives. */
  hook(flight: FlightInfo, payload: HookPayload): void {
    const line = recordLine(flight, payload, this.#now(), this.#scrub);
    if (line) this.#append(flight.id, line);
  }

  /** How one of a flight's permissions was decided. */
  permission(o: PermissionOutcome): void {
    this.#append(o.flightId, {
      at: this.#now(),
      kind: 'permission',
      tool: o.tool,
      about: clip(this.#scrub(o.summary)),
      decision: o.decision,
      how: o.how,
    });
  }

  #append(flightId: string, line: RecordLine): void {
    const file = this.#file(flightId);
    if (!file) return;
    const before = this.#queues.get(flightId) ?? Promise.resolve();
    const next = before
      .then(async () => {
        if (!(await this.#on())) return;
        await mkdir(path.dirname(file), { recursive: true });
        await appendFile(file, `${JSON.stringify(line)}\n`, 'utf8');
        const size = await stat(file).then((s) => s.size);
        if (size > MAX_RECORD_BYTES) await this.#trim(file);
      })
      .catch((err: unknown) =>
        console.error(`daemon: could not write the record of ${flightId}:`, err),
      );
    this.#queues.set(flightId, next);
  }

  /** Keep the newest half of a record that grew past its cap, from the start of a line. */
  async #trim(file: string): Promise<void> {
    const text = await readFile(file, 'utf8');
    const kept = text.slice(text.length - MAX_RECORD_BYTES / 2);
    await writeFile(file, kept.slice(kept.indexOf('\n') + 1), 'utf8');
  }

  /**
   * A flight of the previous run was resumed as `to` (#663): its record continues under the new
   * id instead of being left behind. Queued before `to`'s own lines; any that were written first
   * follow the old ones.
   */
  carry(from: string, to: string): Promise<void> {
    const old = this.#file(from);
    const file = this.#file(to);
    if (!old || !file || old === file) return Promise.resolve();
    const before = this.#queues.get(to) ?? Promise.resolve();
    const next = before
      .then(async () => {
        const earlier = await readFile(old, 'utf8').catch(() => null);
        if (earlier === null) return;
        const since = await readFile(file, 'utf8').catch(() => '');
        await writeFile(file, earlier + since, 'utf8');
        await rm(old, { force: true });
        const size = await stat(file).then((s) => s.size);
        if (size > MAX_RECORD_BYTES) await this.#trim(file);
      })
      .catch((err: unknown) =>
        console.error(`daemon: could not carry the record of ${from} over to ${to}:`, err),
      );
    this.#queues.set(to, next);
    return next;
  }

  /** What a flight did last, for the app's own page. */
  async last(flightId: string): Promise<FlightDid> {
    const file = this.#file(flightId);
    if (!file || !(await this.#on())) return { kept: false, lines: [] };
    await (this.#queues.get(flightId) ?? Promise.resolve());
    return { kept: true, lines: lastDid(await readFile(file, 'utf8').catch(() => '')) };
  }

  /** The flight was closed: its record goes with it. */
  async remove(flightId: string): Promise<void> {
    const file = this.#file(flightId);
    if (!file) return;
    await (this.#queues.get(flightId) ?? Promise.resolve());
    this.#queues.delete(flightId);
    await rm(file, { force: true }).catch((err: unknown) =>
      console.error(`daemon: could not remove the record of ${flightId}:`, err),
    );
  }

  /** Records of flights not in `keep` and untouched for RECORD_KEEP_MS go (at start). */
  async prune(keep: ReadonlySet<string>): Promise<void> {
    if (!this.#dir) return;
    const names = await readdir(this.#dir).catch(() => [] as string[]);
    for (const name of names) {
      const id = name.endsWith('.jsonl') ? name.slice(0, -'.jsonl'.length) : null;
      if (!id || keep.has(id) || !this.#file(id)) continue;
      const file = path.join(this.#dir, name);
      const age = await stat(file).then(
        (s) => this.#now() - s.mtimeMs,
        () => 0,
      );
      if (age > RECORD_KEEP_MS) await rm(file, { force: true }).catch(() => undefined);
    }
  }

  /** Resolves once every line added so far is written (tests). */
  async settled(): Promise<void> {
    await Promise.all(this.#queues.values());
  }
}
