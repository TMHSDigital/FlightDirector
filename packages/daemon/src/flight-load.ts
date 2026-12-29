// What flights' programs cost the PC (docs/SPEC.md, Flights and the CPU): programs a flight's
// commands start run at Below Normal priority (#714), and how much of the CPU each flight uses is
// on its row (#715). The looking runs in a thread of its own (load-worker.ts), so that no Windows
// call holds up the daemon.
import { Worker } from 'node:worker_threads';
import type { Handle, OpenProgram, Processes } from './win-processes.js';

/** What the daemon asks of the thread. */
export type LoadRequest =
  | { type: 'add'; id: string; pid: number }
  | { type: 'remove'; id: string }
  /** It took a prompt: what runs by now came with the session, not from a command. */
  | { type: 'prompted'; id: string }
  | { type: 'low'; on: boolean };
/**
 * What the thread tells: a flight's share of the PC's CPU in percent, how many programs that its
 * commands started run (#641), or what went wrong.
 */
export type LoadReport =
  | { type: 'cpu'; id: string; percent: number }
  | { type: 'running'; id: string; count: number }
  | { type: 'failed'; text: string };

/** How often new programs are looked for. What a lowered one starts is low from the start. */
export const LOOK_EVERY_MS = 250;
/** The CPU is read every so many looks (2 seconds), and the last few readings are averaged. */
const CPU_EVERY_LOOKS = 8;
const CPU_READINGS = 3;
/** Less than this is not worth a word on the row; above it, steps of 5 keep the label calm. */
const CPU_WORTH_SHOWING = 10;
const CPU_STEP = 5;

/** What Claude Code runs a command with. Its MCP servers are other programs, or npx in cmd.exe. */
const SHELLS = new Set(['bash.exe', 'sh.exe', 'pwsh.exe', 'powershell.exe']);

/** The percent to show for a share of the CPU, 0 for none. */
export function shownCpu(percent: number): number {
  const step = Math.min(100, Math.round(percent / CPU_STEP) * CPU_STEP);
  return step < CPU_WORTH_SHOWING ? 0 : step;
}

/** `pid` and everything started by it, directly or not, that still has its parents. */
export function descendants(
  pid: number,
  all: readonly { pid: number; parent: number }[],
): number[] {
  const found = new Set<number>();
  let from = [pid];
  while (from.length > 0) {
    from = all.filter((p) => from.includes(p.parent) && !found.has(p.pid)).map((p) => p.pid);
    for (const p of from) found.add(p);
  }
  found.delete(pid);
  return [...found];
}

interface Watched {
  root: number;
  job: Handle;
  /**
   * Jobs inside the first for what its commands started, the first made with the first of them,
   * so that Git Bash's programs stay the flight's. With the setting on, Windows keeps them at
   * Below Normal there, also one that raises itself, as browsers do (#771). One is enough for most: a program that is in a job of its parent's own as well, as
   * those Node starts are, cannot join its parent's here, and gets the next.
   */
  commands: Handle[];
  programs: Map<number, OpenProgram & { command: boolean; early: boolean }>;
  /** Whether it has taken a prompt yet: a program there before that is one of the session's own. */
  prompted: boolean;
  /** How many programs of its commands were told to run last; null before the first look. */
  running: number | null;
  /** CPU time used at the last readings, oldest first. */
  readings: { at: number; ms: number }[];
  shown: number;
}

/** The thread's side: one job object per flight, looked at again and again. */
export class LoadWatch {
  readonly #native: Processes;
  readonly #report: (report: LoadReport) => void;
  readonly #cores: number;
  readonly #now: () => number;
  readonly #flights = new Map<string, Watched>();
  #low = false;
  #looks = 0;

  constructor(
    native: Processes,
    report: (report: LoadReport) => void,
    cores: number,
    now: () => number = () => performance.now(),
  ) {
    this.#native = native;
    this.#report = report;
    this.#cores = cores;
    this.#now = now;
  }

  receive(request: LoadRequest): void {
    if (request.type === 'add') this.#add(request.id, request.pid);
    else if (request.type === 'remove') this.#remove(request.id);
    else if (request.type === 'prompted') this.#prompted(request.id);
    else this.#setLow(request.on);
  }

  #add(id: string, pid: number): void {
    const native = this.#native;
    const job = native.job();
    if (!job) {
      this.#report({ type: 'failed', text: 'Windows made no job object for a flight' });
      return;
    }
    if (!native.assign(job, pid)) {
      // Gone already, or not ours to touch: that flight goes without.
      native.close(job);
      return;
    }
    // What it started before it was in the job: with an npm install, claude itself.
    for (const child of descendants(pid, native.all())) native.assign(job, child);
    this.#flights.set(id, {
      ...{ root: pid, job, commands: [], programs: new Map(), readings: [], shown: 0 },
      ...{ prompted: false, running: null },
    });
  }

  #prompted(id: string): void {
    const flight = this.#flights.get(id);
    if (!flight || flight.prompted) return;
    this.#lookAt(flight);
    flight.prompted = true;
  }

  #remove(id: string): void {
    const flight = this.#flights.get(id);
    if (!flight) return;
    this.#flights.delete(id);
    for (const p of flight.programs.values()) this.#native.close(p.handle);
    // Its programs may outlive it, and a job nobody can reach would hold them for good.
    for (const job of flight.commands) {
      if (this.#low) this.#native.hold(job, false);
      this.#native.close(job);
    }
    this.#native.close(flight.job);
  }

  #setLow(on: boolean): void {
    if (on === this.#low) return;
    this.#low = on;
    for (const flight of this.#flights.values()) {
      for (const job of flight.commands) this.#native.hold(job, on);
      this.#setPriority(flight);
      if (on) continue;
      // What a low one started since the last look is low too. Its parent is not any more, so what
      // starts from here on is not either.
      this.#lookAt(flight);
      this.#setPriority(flight);
    }
  }

  #setPriority(flight: Watched): void {
    for (const p of flight.programs.values()) {
      if (!p.command) continue;
      if (this.#low) this.#native.lower(p.handle);
      else this.#native.raise(p.handle);
    }
  }

  /** Put a program of a command into the flight's job for those, or a next one if refused. */
  #keep(flight: Watched, pid: number): void {
    if (flight.commands.some((job) => this.#native.assign(job, pid))) return;
    const job = this.#native.commandJob();
    if (!job) return;
    if (this.#low) this.#native.hold(job, true);
    if (this.#native.assign(job, pid)) flight.commands.push(job);
    else this.#native.close(job);
  }

  /** One look: new programs are lowered if a command started them, and the CPU is read. */
  look(): void {
    const readCpu = this.#looks++ % CPU_EVERY_LOOKS === 0;
    for (const [id, flight] of this.#flights) {
      this.#lookAt(flight);
      if (readCpu) this.#readCpu(id, flight);
      const count = programsOfCommands(flight);
      if (count === flight.running) continue;
      flight.running = count;
      this.#report({ type: 'running', id, count });
    }
  }

  #lookAt(flight: Watched): void {
    const { programs } = flight;
    const running = this.#native.pids(flight.job);
    if (!running) return;
    const now = new Set(running);
    for (const [pid, p] of programs) {
      if (now.has(pid)) continue;
      this.#native.close(p.handle);
      programs.delete(pid);
    }
    const added: number[] = [];
    for (const pid of running) {
      if (programs.has(pid)) continue;
      const open = this.#native.open(pid);
      // It ended in between, or it is not ours to look at.
      if (!open) continue;
      programs.set(pid, { ...open, command: false, early: !flight.prompted });
      added.push(pid);
    }
    for (const pid of added) {
      const p = programs.get(pid);
      if (!p || !ofCommand(flight, pid)) continue;
      p.command = true;
      this.#keep(flight, pid);
      // Also when Windows refused the job: it is then lowered this once.
      if (this.#low) this.#native.lower(p.handle);
    }
  }

  #readCpu(id: string, flight: Watched): void {
    const ms = this.#native.cpuMs(flight.job);
    if (ms === null) return;
    const at = this.#now();
    flight.readings.push({ at, ms });
    if (flight.readings.length > CPU_READINGS + 1) flight.readings.shift();
    const first = flight.readings[0] as { at: number; ms: number };
    if (at <= first.at) return;
    const percent = shownCpu((100 * (ms - first.ms)) / ((at - first.at) * this.#cores));
    if (percent === flight.shown) return;
    flight.shown = percent;
    this.#report({ type: 'cpu', id, percent });
  }
}

/**
 * Whether a command started the program: it is Claude Code's shell for one, or under one. Git
 * Bash starts a program from a copy of itself that ends at once, so one that came after the first
 * prompt and whose own parent is gone is a command's too (#771), but for Claude Code's own.
 */
function ofCommand({ root, programs }: Watched, pid: number): boolean {
  // An npm install runs claude from a cmd.exe of its own.
  const shim = programs.get(root)?.name === 'cmd.exe';
  const isClaude = (p: number) => (shim ? programs.get(p)?.parent === root : p === root);
  const seen = new Set<number>();
  for (let at = pid; !seen.has(at); ) {
    seen.add(at);
    const p = programs.get(at);
    if (!p || at === root) return false;
    if (p.command) return true;
    if (!programs.has(p.parent)) return !p.early && p.name !== 'claude.exe';
    if (SHELLS.has(p.name)) {
      if (isClaude(p.parent)) return true;
      // Claude Code starts PowerShell through a cmd.exe that sets the code page.
      const above = programs.get(p.parent);
      if (above?.name === 'cmd.exe' && p.parent !== root && isClaude(above.parent)) return true;
    }
    at = p.parent;
  }
  return false;
}

/**
 * How many programs run that a command of the flight's started (#641): those under Claude Code's
 * shells, and those whose own parent has ended (a server a command left running). What came with
 * the session (an MCP server, also one started through a shell) is none, nor what that starts.
 */
function programsOfCommands({ root, programs }: Watched): number {
  let count = 0;
  for (const [pid, p] of programs) {
    if (pid === root || p.early) continue;
    let at: number | undefined = p.parent;
    const seen = new Set<number>();
    while (at !== undefined && at !== root && !seen.has(at)) {
      seen.add(at);
      const above = programs.get(at);
      if (above?.early) break;
      at = above?.parent;
    }
    const ofSession = at !== undefined && at !== root;
    if (!ofSession && (p.command || at === undefined)) count++;
  }
  return count;
}

type Thread = {
  postMessage(request: LoadRequest): void;
  on(event: 'message', listener: (report: LoadReport) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  unref(): void;
};

/** The parts of the flight registry this needs. */
interface Flights {
  list(): readonly { id: string; pid: number; exit: unknown }[];
  onChange(listener: () => void): unknown;
  onHook(listener: (flightId: string, payload: { hook_event_name: string }) => void): unknown;
  setCpu(flightId: string, percent: number): void;
}

/**
 * The daemon's side: tells the thread of each flight that starts and ends. A thread that fails is
 * logged and not started again: flights then run as they did without it, at normal priority.
 */
export class FlightLoad {
  readonly #flights: Flights;
  readonly #start: () => Thread;
  /** The flights the thread was told of, with the process id each had: a woken one has another. */
  readonly #watched = new Map<string, number>();
  readonly #running = new Map<string, number>();
  #thread: Thread | null = null;
  #failed = false;
  #low: boolean;

  constructor(
    flights: Flights,
    low: boolean,
    start: () => Thread = () => new Worker(new URL('./load-worker.js', import.meta.url)),
  ) {
    this.#flights = flights;
    this.#low = low;
    this.#start = start;
    flights.onChange(() => this.#sync());
    flights.onHook((id, { hook_event_name: event }) => {
      if (event !== 'UserPromptSubmit' || !this.#watched.has(id)) return;
      this.#thread?.postMessage({ type: 'prompted', id });
    });
    this.#sync();
  }

  /** The user's setting: whether programs of commands run at Below Normal priority. */
  setLow(on: boolean): void {
    if (on === this.#low) return;
    this.#low = on;
    this.#thread?.postMessage({ type: 'low', on });
  }

  /** How many programs that a flight's commands started still run; null when that is not known. */
  running(id: string): number | null {
    return this.#running.get(id) ?? null;
  }

  #sync(): void {
    if (this.#failed) return;
    // A flight that has just been made has no process id yet (0).
    const running = new Map(
      this.#flights.list().flatMap((f) => (f.exit || !f.pid ? [] : [[f.id, f.pid]])),
    );
    for (const [id, pid] of this.#watched) {
      if (running.get(id) === pid) continue;
      this.#watched.delete(id);
      this.#running.delete(id);
      this.#thread?.postMessage({ type: 'remove', id });
    }
    for (const [id, pid] of running) {
      if (this.#watched.has(id)) continue;
      this.#watched.set(id, pid);
      this.#started().postMessage({ type: 'add', id, pid });
    }
  }

  #started(): Thread {
    if (this.#thread) return this.#thread;
    const thread = this.#start();
    thread.on('message', (report) => {
      if (report.type === 'cpu') this.#flights.setCpu(report.id, report.percent);
      else if (report.type === 'running') {
        if (this.#watched.has(report.id)) this.#running.set(report.id, report.count);
      } else console.error(`daemon: flights' programs cannot all be watched: ${report.text}`);
    });
    thread.on('error', (err) => {
      this.#failed = true;
      this.#thread = null;
      this.#running.clear();
      for (const id of this.#watched.keys()) this.#flights.setCpu(id, 0);
      console.error(
        "daemon: flights' programs are no longer watched, nor run at low priority:",
        err,
      );
    });
    // It never keeps the daemon running.
    thread.unref();
    thread.postMessage({ type: 'low', on: this.#low });
    this.#thread = thread;
    return thread;
  }
}
