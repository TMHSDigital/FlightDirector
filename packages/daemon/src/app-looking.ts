// Shows connected apps the board (docs/SPEC.md, Connected apps; #691): the whole of it when an
// app connects and after each change, at most four times a second, and the two things an app may
// ask while it looks. What is in it is app-board.ts's.
import { type AppMessage, errorText } from '@fd/shared';
import { appBoard, type BoardFacts, cutText, FlightRevs } from './app-board.js';
import type { AppConnection } from './apps.js';

const BOARD_EVERY_MS = 250;
/** Settings, folders, and a limit that ran out come with no change of their own. */
const REFRESH_MS = 5_000;
const SHOW_EVERY_MS = 5_000;
export const MAX_APP_LAST = 600;

export interface LookingSource {
  /**
   * What has to be read first; then everything but what this adds itself, all of one moment.
   */
  facts: () => Promise<() => Omit<BoardFacts, 'front' | 'rev'>>;
  /** The flights and what waits in them, now. */
  revs: () => Parameters<FlightRevs['observe']>;
  /** The start of Claude's last message in a flight. */
  last: (flight: string) => string | null;
  /** Bring FlightDirector to the front, at a flight or as it is. */
  show: (flight: string | null) => void;
  now?: () => number;
}

export class AppLooking {
  readonly #source: LookingSource;
  readonly #revs = new FlightRevs();
  /** What each app was last sent, so a board that says the same is not sent again. */
  readonly #apps = new Map<AppConnection, string>();
  readonly #now: () => number;
  #front = false;
  #sentAt = 0;
  #shownAt = Number.NEGATIVE_INFINITY;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #sending = false;
  /** Something changed while a board was made: the next one goes out soon, not at the refresh. */
  #dirty = false;

  constructor(source: LookingSource) {
    this.#source = source;
    this.#now = source.now ?? (() => performance.now());
  }

  get front(): boolean {
    return this.#front;
  }
  setFront(front: boolean): void {
    if (front === this.#front) return;
    this.#front = front;
    this.changed();
  }

  /** Something on the board changed. Called for every change, since each one counts in `rev`. */
  changed(): void {
    this.#revs.observe(...this.#source.revs());
    if (this.#sending) this.#dirty = true;
    else this.#soon(BOARD_EVERY_MS);
  }

  /** A flight's number now; an act names the one it was made for. */
  rev(id: string): number {
    this.#revs.observe(...this.#source.revs());
    return this.#revs.of(id);
  }

  ready(connection: AppConnection): (message: AppMessage) => void {
    this.#apps.set(connection, '');
    void this.#send();
    return (message) => this.#asked(connection, message);
  }
  gone(app: string): void {
    for (const connection of this.#apps.keys()) {
      if (connection.app === app) this.#apps.delete(connection);
    }
    if (this.#apps.size === 0 && this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }

  #soon(ms: number): void {
    if (this.#apps.size === 0) return;
    if (this.#timer) clearTimeout(this.#timer);
    const wait = Math.max(0, this.#sentAt + ms - this.#now());
    this.#timer = setTimeout(() => void this.#send(), wait);
    this.#timer.unref();
  }

  async #send(): Promise<void> {
    if (this.#sending) {
      this.#dirty = true;
      return;
    }
    this.#sending = true;
    try {
      const snapshot = await this.#source.facts();
      // From here to the end in one go, so a flight's number belongs to what is said of it.
      const facts = snapshot();
      this.#dirty = false;
      this.#revs.observe(...this.#source.revs());
      const board = appBoard({ ...facts, front: this.#front, rev: (id) => this.#revs.of(id) });
      const text = JSON.stringify(board);
      for (const [connection, last] of this.#apps) {
        if (last === text) continue;
        this.#apps.set(connection, text);
        connection.send(board);
      }
    } catch (err) {
      console.error(`daemon: the board could not be shown to an app: ${errorText(err)}`);
    } finally {
      this.#sending = false;
      this.#sentAt = this.#now();
      this.#soon(this.#dirty ? BOARD_EVERY_MS : REFRESH_MS);
      this.#dirty = false;
    }
  }

  #asked(connection: AppConnection, message: AppMessage): void {
    if (message.type === 'detail') {
      const said = this.#source.last(message.flight);
      const last = said === null ? null : cutText(said, MAX_APP_LAST);
      connection.send({ type: 'detail', id: message.id, flight: message.flight, last });
    } else if (message.type === 'show') {
      const now = this.#now();
      if (now - this.#shownAt < SHOW_EVERY_MS) return;
      this.#shownAt = now;
      this.#source.show(message.flight ?? null);
    }
  }
}
