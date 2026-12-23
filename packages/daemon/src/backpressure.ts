import type { ServerMessage } from '@fd/shared';

/** The part of a WebSocket the output gate needs, so a test can pass a fake. */
export interface GatedSocket {
  readonly readyState: number;
  readonly OPEN: number;
  /** Bytes queued for the client and not yet written to the network. */
  readonly bufferedAmount: number;
  send(data: string): void;
}

export interface OutputGateOptions {
  /** Terminal output is skipped while more than this many bytes are queued. */
  cap?: number;
  /** A skipped flight gets its snapshot once the queue is down to this many bytes. */
  resume?: number;
  /** How often a socket that is behind is looked at again, in ms. */
  pollMs?: number;
}

// A client that reads keeps the queue near empty; megabytes queued means it has stopped reading
// (a frozen window, a stalled pipe) while its flights keep printing.
const CAP = 4 * 1024 * 1024;
const RESUME = 1024 * 1024;
const POLL_MS = 250;

/**
 * Messages that carry the whole of something (the flight list, one flight, the missions, the
 * cards), so the newest replaces every earlier one: the key that tells which earlier one it
 * replaces.
 */
function replaces(msg: ServerMessage): string | null {
  switch (msg.type) {
    case 'flights':
    case 'missions':
    case 'permissions':
    case 'assistant-asks':
    case 'assistant-level':
    case 'assistant-repeat':
    case 'settings':
    case 'sign-in':
    case 'app-acts':
    case 'resume-unsaved':
      return msg.type;
    case 'board-notes':
      return `board-notes:${msg.constellationId}`;
    case 'flight':
      return `flight:${msg.flight.id}`;
    default:
      return null;
  }
}

/**
 * Sends to one client without letting what it has not read pile up in memory when the client is
 * not reading. While more than `cap` bytes are queued, a flight's output is skipped, and of a
 * message that carries the whole of something (the flight list, a hundred flights of it, sent on
 * every change) only the newest is held (#376). Once the queue has drained, the held ones are sent
 * and `resync` is called for the skipped flights, one at a time while the queue stays drained, to
 * send a snapshot that replaces what was missed (#565). Every other message is always sent: they
 * are small, and the board needs them.
 */
export function outputGate(
  socket: GatedSocket,
  resync: (flightId: string) => void,
  { cap = CAP, resume = RESUME, pollMs = POLL_MS }: OutputGateOptions = {},
): {
  send(msg: ServerMessage): void;
  /** The client detached from this flight: it is owed no snapshot. */
  forget(flightId: string): void;
  /** The socket closed. */
  dispose(): void;
} {
  // Flights whose output was skipped, waiting for a snapshot.
  const behind = new Set<string>();
  // The newest of each whole-state message, held while the client was behind.
  const held = new Map<string, ServerMessage>();
  let timer: NodeJS.Timeout | null = null;
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  const watch = () => {
    if (!timer) {
      timer = setInterval(check, pollMs);
      timer.unref();
    }
  };
  const check = () => {
    if (socket.readyState !== socket.OPEN) {
      behind.clear();
      held.clear();
    } else if (socket.bufferedAmount <= resume) {
      const waiting = [...held.values()];
      held.clear();
      for (const msg of waiting) socket.send(JSON.stringify(msg));
      // One snapshot at a time, only while the client keeps up; the rest wait for the next look.
      // All at once, a client behind on many busy flights was put straight back over the cap by
      // the snapshots alone, every round, and got no live output again (#565).
      for (const id of [...behind]) {
        if (socket.bufferedAmount > resume) break;
        behind.delete(id);
        try {
          resync(id);
        } catch {
          // The flight was closed meanwhile: nothing to catch up on.
        }
      }
    }
    if (behind.size === 0 && held.size === 0) stop();
  };
  return {
    send(msg) {
      if (socket.readyState !== socket.OPEN) return;
      if (msg.type === 'output') {
        if (behind.has(msg.flightId)) return;
        if (socket.bufferedAmount > cap) {
          behind.add(msg.flightId);
          watch();
          return;
        }
      } else if (msg.type === 'snapshot') {
        // A snapshot holds everything printed so far, skipped output included.
        behind.delete(msg.flightId);
      } else {
        const key = replaces(msg);
        if (key !== null) {
          // The whole list is newer than every flight's own message held before it.
          if (msg.type === 'flights') {
            for (const k of held.keys()) if (k.startsWith('flight:')) held.delete(k);
          }
          // A flight's own message goes after a list held before it, never ahead of it, or the
          // list would then bring back what the flight was before.
          if (socket.bufferedAmount > cap || (msg.type === 'flight' && held.has('flights'))) {
            // A held list drops every flight message held before it, so one held is after it.
            held.set(key, msg);
            watch();
            return;
          }
          // Sent now, it is newer than one held.
          held.delete(key);
        }
      }
      socket.send(JSON.stringify(msg));
    },
    forget(flightId) {
      behind.delete(flightId);
      if (behind.size === 0 && held.size === 0) stop();
    },
    dispose() {
      behind.clear();
      held.clear();
      stop();
    },
  };
}
