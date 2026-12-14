// Record a bug (docs/SPEC.md, Detailed logging, #521): the trace at Debug for a set time, then
// back to the user's own setting, which is never changed. Held in the daemon's memory only, so a
// closed window cannot leave it on, and a restart ends it.
import { RECORD_MINUTES, type RecordingState } from '@fd/shared';
import type { Tracer } from './trace.js';

export class RecordingService {
  readonly #trace: Pick<Tracer, 'setFloor' | 'info'>;
  readonly #now: () => number;
  #active: { since: number; until: number } | null = null;
  #last: { since: number; until: number } | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  readonly #listeners: (() => void)[] = [];

  constructor(trace: Pick<Tracer, 'setFloor' | 'info'>, now: () => number = Date.now) {
    this.#trace = trace;
    this.#now = now;
  }

  /** Record at Debug for `minutes` from now; while one runs, its end moves and its start stays. */
  start(minutes: number = RECORD_MINUTES.default): RecordingState {
    const now = this.#now();
    const ms = Math.min(Math.max(minutes, 1), RECORD_MINUTES.max) * 60_000;
    if (this.#timer) clearTimeout(this.#timer);
    this.#active = { since: this.#active?.since ?? now, until: now + ms };
    this.#trace.setFloor('debug');
    this.#timer = setTimeout(() => this.stop(), ms);
    this.#timer.unref?.();
    this.#trace.info('trace', 'record start', {}, { minutes: ms / 60_000 });
    this.#changed();
    return this.state();
  }

  /** End the recording now (by the user, or its time ran out); the window it covered is kept. */
  stop(): RecordingState {
    if (!this.#active) return this.state();
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    // Said while it is still on, so the trace has where it ends.
    this.#trace.info('trace', 'record stop');
    this.#last = { since: this.#active.since, until: this.#now() };
    this.#active = null;
    this.#trace.setFloor(null);
    this.#changed();
    return this.state();
  }

  state(): RecordingState {
    return { active: this.#active, last: this.#last };
  }

  onChange(listener: () => void): void {
    this.#listeners.push(listener);
  }

  #changed(): void {
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch (err) {
        console.error('daemon: a recording listener failed:', err);
      }
    }
  }
}
