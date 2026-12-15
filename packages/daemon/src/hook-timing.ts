// How long the daemon takes to answer each hook (#522). Claude Code takes a hook that has not
// answered by its timeout (TIMEOUT, 2 seconds) as answered, so a PreToolUse answer the daemon gives
// late (mission ownership, the Assistant's guard) lets the call through. A PermissionRequest is
// held on purpose while the user answers its card, so it is never timed.
import { TIMEOUT } from './hook-settings.js';
import { trace } from './trace.js';

/** An answer slower than this is written to the detailed trace and counted. */
export const SLOW_HOOK_MS = 500;
/** Past this Claude Code went on without the answer. */
export const LATE_HOOK_MS = TIMEOUT * 1000;
/**
 * Past this an answer may already be too late: Claude Code starts its clock before the hook reaches
 * the daemon, so a refusal this slow is not told as one (#548).
 */
export const MAYBE_LATE_HOOK_MS = LATE_HOOK_MS - 200;
/** How many of the slowest answers are kept for Copy diagnostics. */
export const MAX_SLOWEST = 5;

export interface SlowHook {
  event: string;
  ms: number;
}

export class HookTimes {
  #slow = 0;
  #slowest: SlowHook[] = [];
  readonly #late = new Set<string>();
  readonly #warn: (line: string) => void;

  constructor(warn: (line: string) => void = (line) => console.warn(line)) {
    this.#warn = warn;
  }

  /**
   * One hook answered after `ms`. `event` is a name the daemon knows (anything else is counted as
   * "other"), so no text from the hook reaches daemon.log or the report.
   */
  record(event: string, ms: number, ids: { flightId: string; tool?: string }): void {
    if (event === 'PermissionRequest' || ms <= SLOW_HOOK_MS) return;
    const rounded = Math.round(ms);
    this.#slow += 1;
    trace.info('hooks', 'slow answer', { flightId: ids.flightId }, () => ({
      event,
      ...(ids.tool ? { tool: ids.tool } : {}),
      ms: rounded,
    }));
    this.#slowest = [...this.#slowest, { event, ms: rounded }]
      .sort((a, b) => b.ms - a.ms)
      .slice(0, MAX_SLOWEST);
    if (ms > LATE_HOOK_MS && !this.#late.has(event)) {
      this.#late.add(event);
      this.#warn(
        `daemon: hook ${event} answered after ${rounded} ms: Claude Code went on without it (said once per event this run)`,
      );
    }
  }

  /** How many answers were slow this run, and the slowest of them. */
  summary(): { slow: number; slowest: readonly SlowHook[] } {
    return { slow: this.#slow, slowest: this.#slowest };
  }
}

/** The daemon's own, for the hook route and Copy diagnostics. */
export const hookTimes = new HookTimes();
