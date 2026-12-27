import {
  type AssistantAsk,
  type AssistantLevelState,
  type BoardNote,
  type ClientMessage,
  type FlightId,
  type FlightInfo,
  INPUT_MAX,
  type MissionInfo,
  type MissionLogEntry,
  type PermissionCard,
  type PlanUsage,
  parseMessage,
  type QuestionCard,
  type RecordingState,
  type RepeatState,
  ServerMessage,
  type Settings,
  type SignInState,
} from '@fd/shared';
import { DROPPED_LIST_ERROR } from './daemonError';
import { reportPageError } from './pageErrors';
import { traceUi } from './uiTrace';

/** The part of a browser WebSocket the client uses, so tests can pass a fake. */
export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
}

export type TileMessage = Exclude<
  Extract<ServerMessage, { flightId: FlightId }>,
  { type: 'git-changed' }
>;

/** What the daemon pushes besides tile output; each is optional. */
export interface ClientEvents {
  /** The connection is open, the first time and after each `reopen`. */
  onOpened?: () => void;
  /** A constellation's board notes, all of them. */
  onBoardNotes?: (constellationId: string, notes: BoardNote[]) => void;
  /** Every mission, whenever one changes. */
  onMissions?: (missions: MissionInfo[]) => void;
  /** The permissions that flights in no mission are waiting on, whenever they change. */
  onPermissions?: (permissions: PermissionCard[]) => void;
  /** Every flight's question cards, whenever they change (#637). */
  onQuestions?: (questions: QuestionCard[]) => void;
  onUsage?: (usage: PlanUsage | null) => void;
  /** A new line in a mission's log. */
  onMissionLog?: (missionId: string, entry: MissionLogEntry) => void;
  onSignIn?: (state: SignInState) => void;
  /** What the Assistant is asking the user to allow, whenever that changes. */
  onAssistantAsks?: (asks: AssistantAsk[]) => void;
  /** The Assistant's level as the daemon holds it, whenever it changes. */
  onAssistantLevel?: (state: AssistantLevelState) => void;
  /** The repeating quick action as the daemon holds it. */
  onAssistantRepeat?: (state: RepeatState) => void;
  /** How many daemon errors the user has not seen in Settings, Logs (#524). */
  onDaemonErrors?: (unseen: number) => void;
  /** Record a bug, running or last ended (#521). */
  onRecording?: (state: RecordingState) => void;
  /**
   * An `error` message: the answer to a bad request from this window, or, with `stray`, the daemon
   * saying it hit an unexpected error outside any request and carried on. Always written to the
   * console as well.
   */
  onError?: (message: string, stray: boolean) => void;
}
type TileHandler = (msg: TileMessage) => void;

const OPEN = 1;
/** How long a tile's size must hold still before it is sent to the daemon. */
const RESIZE_QUIET_MS = 120;

/**
 * Split input into pieces of at most `max` characters, never between the two halves of a
 * surrogate pair, so each piece is valid text on its own.
 */
export function inputChunks(data: string, max = INPUT_MAX): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (data.length - start > max) {
    let end = start + max;
    const last = data.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
    chunks.push(data.slice(start, end));
    start = end;
  }
  chunks.push(data.slice(start));
  return chunks;
}

/** The `type` of a message that did not pass the schema, if it has one. */
function messageType(raw: string): unknown {
  try {
    return (JSON.parse(raw) as { type?: unknown } | null)?.type;
  } catch {
    return undefined;
  }
}

/**
 * One WebSocket per window, shared by every tile. Messages carry a flightId, so each is routed to
 * the tile attached to that flight. A flight is shown in at most one tile, so a new attach for a
 * flight replaces the previous handler.
 */
export class DaemonClient {
  #socket: SocketLike;
  readonly #wire: (socket: SocketLike) => void;
  readonly #tiles = new Map<FlightId, { handler: TileHandler; cols: number; rows: number }>();
  readonly #resizes = new Map<FlightId, ReturnType<typeof setTimeout>>();
  /** Whether the last flight list from the daemon failed the schema and was dropped. */
  #listDropped = false;
  /** The flight list as last heard: a `flight` message replaces its one entry (#340). */
  #flights: FlightInfo[] | null = null;

  constructor(
    socket: SocketLike,
    onFlights: (flights: FlightInfo[]) => void,
    onGitChanged: (flightId: FlightId) => void = () => {},
    /** The connection to the daemon ended; nothing sent from here on reaches it. */
    onClosed: () => void = () => {},
    /** Settings were saved, from this window or another. */
    onSettings: (settings: Settings) => void = () => {},
    /** Whether the daemon cannot save flights for resume (flights.json could not be read). */
    onResumeUnsaved: (unsaved: boolean) => void = () => {},
    events: ClientEvents = {},
  ) {
    this.#socket = socket;
    this.#wire = (socket) => {
      socket.onclose = () => {
        if (this.#socket === socket) onClosed();
      };
      socket.onopen = () => {
        this.#send({ type: 'subscribe-flights' });
        for (const [flightId, { cols, rows }] of this.#tiles) {
          this.#sendAttach(flightId, cols, rows);
        }
        events.onOpened?.();
      };
      socket.onmessage = onMessage;
    };
    const onMessage = (event: MessageEvent) => {
      const msg = parseMessage(ServerMessage, String(event.data));
      if (!msg) {
        // Dropped, so the board keeps what it had; say so where a developer can find it.
        console.error(
          'board: a message from the daemon did not pass the schema:',
          String(event.data).slice(0, 300),
        );
        traceUi('ws', 'schema failure', {}, { type: messageType(String(event.data)) });
        // A dropped flight list leaves every row as it was, which looks like a working board:
        // raise the daemon error notice, once until a list arrives that can be read.
        const type = messageType(String(event.data));
        // In daemon.log and the error list too, whatever the trace level (#592): its type only,
        // never what it carried.
        const named = typeof type === 'string' ? `"${type.slice(0, 40)}" message` : 'message';
        reportPageError('schema', `a ${named} from the daemon did not pass the schema`);
        if (!this.#listDropped && (type === 'flights' || type === 'flight')) {
          this.#listDropped = true;
          events.onError?.(DROPPED_LIST_ERROR, true);
        }
        return;
      }
      if (msg.type === 'flights') {
        this.#listDropped = false;
        this.#flights = msg.flights;
        onFlights(msg.flights);
      } else if (msg.type === 'flight') {
        // Only a flight the list has: one added comes in a whole list first.
        const at = this.#flights?.findIndex((f) => f.id === msg.flight.id) ?? -1;
        if (this.#flights && at >= 0) {
          const next = [...this.#flights];
          next[at] = msg.flight;
          this.#flights = next;
          onFlights(next);
        }
      } else if (msg.type === 'git-changed') onGitChanged(msg.flightId);
      else if (msg.type === 'settings') onSettings(msg.settings);
      else if (msg.type === 'resume-unsaved') onResumeUnsaved(msg.unsaved);
      else if (msg.type === 'board-notes') events.onBoardNotes?.(msg.constellationId, msg.notes);
      else if (msg.type === 'missions') events.onMissions?.(msg.missions);
      else if (msg.type === 'permissions') events.onPermissions?.(msg.permissions);
      else if (msg.type === 'questions') events.onQuestions?.(msg.questions);
      else if (msg.type === 'usage') events.onUsage?.(msg.usage);
      else if (msg.type === 'mission-log') events.onMissionLog?.(msg.missionId, msg.entry);
      else if (msg.type === 'sign-in') events.onSignIn?.(msg.state);
      else if (msg.type === 'assistant-asks') events.onAssistantAsks?.(msg.asks);
      else if (msg.type === 'assistant-level') events.onAssistantLevel?.(msg.state);
      else if (msg.type === 'assistant-repeat') events.onAssistantRepeat?.(msg.state);
      else if (msg.type === 'daemon-errors') events.onDaemonErrors?.(msg.unseen);
      else if (msg.type === 'recording') events.onRecording?.(msg.state);
      else if (msg.type === 'error') {
        console.error('daemon:', msg.message);
        events.onError?.(msg.message, msg.stray === true);
      } else this.#tiles.get(msg.flightId)?.handler(msg);
    };
    this.#wire(socket);
  }

  /**
   * Go on over a new socket after the last one closed (#720): the daemon sends everything again,
   * and each tile gets its terminal as it is now. The board, its dialogs, and unsaved edits stay.
   */
  reopen(socket: SocketLike): void {
    const old = this.#socket;
    this.#socket = socket;
    this.#wire(socket);
    old.onmessage = null;
    old.close();
  }

  /**
   * Attach a tile to a flight at its current size; it receives a snapshot, then live output.
   * Returns a function that detaches this tile.
   */
  attach(flightId: FlightId, cols: number, rows: number, handler: TileHandler): () => void {
    // A size still waiting to be sent belongs to the tile that was here before: this one sends
    // its own, and the old one must not land after it.
    this.#dropResize(flightId);
    this.#tiles.set(flightId, { handler, cols, rows });
    this.#sendAttach(flightId, cols, rows);
    return () => {
      if (this.#tiles.get(flightId)?.handler !== handler) return;
      this.#tiles.delete(flightId);
      // Nor after the flight moved to another window (a pop-out), whose size is the one to keep.
      this.#dropResize(flightId);
      this.#send({ type: 'detach', flightId });
    };
  }

  /**
   * Typed or pasted text. A paste over INPUT_MAX goes as several messages, in order. False when
   * the socket is not open, so it went nowhere: it is never kept to send later (#572).
   */
  input(flightId: FlightId, data: string): boolean {
    if (this.#socket.readyState !== OPEN) return false;
    for (const chunk of inputChunks(data)) this.#send({ type: 'input', flightId, data: chunk });
    return true;
  }

  /**
   * The tile's new size. A drag resizes a tile many times a second, and each resize makes the
   * daemon reflow the flight's scrollback, so only the size after RESIZE_QUIET_MS without changes
   * is sent.
   */
  resize(flightId: FlightId, cols: number, rows: number): void {
    const tile = this.#tiles.get(flightId);
    if (tile) Object.assign(tile, { cols, rows });
    clearTimeout(this.#resizes.get(flightId));
    this.#resizes.set(
      flightId,
      setTimeout(() => {
        this.#resizes.delete(flightId);
        this.#send({ type: 'resize', flightId, cols, rows });
      }, RESIZE_QUIET_MS),
    );
  }

  setMuted(flightId: FlightId, muted: boolean): void {
    this.#send({ type: 'set-muted', flightId, muted });
  }

  /** The user has read that a call of this flight's was not run (#705). */
  dismissLapsed(flightId: FlightId): void {
    this.#send({ type: 'dismiss-lapsed', flightId });
  }

  /** Keep a flight to the user, or give it back to the Assistant (#538). */
  setHandsOff(flightId: FlightId, handsOff: boolean): void {
    this.#send({ type: 'set-hands-off', flightId, handsOff });
  }

  /** Rename a flight; null goes back to its folder name. */
  setName(flightId: FlightId, name: string | null): void {
    this.#send({ type: 'set-name', flightId, name });
  }

  /** Type the flight's pending first prompt now (its hooks are not reaching the daemon). */
  sendPrompt(flightId: FlightId): void {
    this.#send({ type: 'send-prompt', flightId });
  }

  /** Wake a flight that is asleep (#641), also after that failed. */
  wake(flightId: FlightId): void {
    this.#send({ type: 'wake', flightId });
  }

  /** The user is looking at this flight, so a done flight becomes idle. */
  seen(flightId: FlightId): void {
    this.#send({ type: 'seen', flightId });
  }

  close(): void {
    for (const timer of this.#resizes.values()) clearTimeout(timer);
    this.#resizes.clear();
    this.#socket.close();
  }

  #dropResize(flightId: FlightId): void {
    clearTimeout(this.#resizes.get(flightId));
    this.#resizes.delete(flightId);
  }

  #sendAttach(flightId: FlightId, cols: number, rows: number): void {
    // Size first, so the snapshot is serialized at this tile's size.
    this.#send({ type: 'resize', flightId, cols, rows });
    this.#send({ type: 'attach', flightId });
  }

  #send(msg: ClientMessage): void {
    if (this.#socket.readyState === OPEN) this.#socket.send(JSON.stringify(msg));
  }
}
