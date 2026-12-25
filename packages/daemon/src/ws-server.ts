// The WebSocket the windows subscribe on: flight lists, terminals, and pushes.
import type http from 'node:http';
import { ClientMessage, errorText, parseMessage, type ServerMessage } from '@fd/shared';
import { WebSocketServer } from 'ws';
import { outputGate } from './backpressure.js';
import { FlightError, type FlightRegistry, type Subscriber } from './flights.js';
import { missionList } from './mission-start.js';
import type { MissionService } from './missions.js';
import type { Services } from './routes/types.js';
import { loopTime } from './stall-watch.js';
import { trace } from './trace.js';

function handleClientMessage(
  registry: FlightRegistry,
  missions: MissionService,
  sub: Subscriber,
  msg: ClientMessage,
): void {
  switch (msg.type) {
    case 'subscribe-flights':
      registry.subscribeFlights(sub);
      break;
    case 'attach':
      registry.attach(msg.flightId, sub);
      break;
    case 'seen':
      registry.seen(msg.flightId);
      break;
    case 'set-muted':
      registry.setMuted(msg.flightId, msg.muted);
      break;
    case 'dismiss-lapsed':
      registry.dismissLapsed(msg.flightId);
      break;
    case 'set-hands-off':
      registry.setHandsOff(msg.flightId, msg.handsOff);
      break;
    case 'set-name': {
      // A mission knows its Director and members by name (ownership, the Director's tools), so
      // theirs stay as they are.
      const flight = registry.find(msg.flightId);
      if (flight?.constellation && missions.get(flight.constellation.id)) break;
      registry.setName(msg.flightId, msg.name);
      break;
    }
    case 'send-prompt':
      registry.sendPrompt(msg.flightId);
      break;
    case 'detach':
      registry.detach(msg.flightId, sub);
      break;
    case 'input':
      registry.input(msg.flightId, msg.data);
      break;
    case 'resize':
      registry.resize(msg.flightId, msg.cols, msg.rows, sub);
      break;
  }
}

/**
 * Who an upgrade is from, when it is allowed: nothing more for a window of the app, and for a
 * paired phone (phone-server.ts) what to call once its socket is open.
 */
export interface SocketGrant {
  /** The socket is open; `close` ends it. Returns what to call when it has closed. */
  opened?: (close: () => void) => () => void;
  /** A message that changes something arrived, by its type, for the phone's log. */
  acted?: (type: string) => void;
  /** A phone: it never sets a terminal's size while a tile at the PC shows the flight. */
  viewer?: boolean;
}

let connections = 0;

/** Message types that change nothing, or are typing: never logged for a phone. */
const QUIET = new Set(['subscribe-flights', 'attach', 'detach', 'seen', 'input', 'resize']);

/**
 * Take the WebSocket upgrades `allow` grants (a window's, which carry the daemon's token; a
 * paired phone's at the phone listener): each subscribes to the flight list, its tiles'
 * terminals, and the pushes (missions, cards, notes, sign-in).
 */
/**
 * The board socket's server. Each frame is handled in a turn of its own (#595): a window that opens
 * or reconnects attaches every tile at once, each attach serializes that flight's whole terminal
 * (10 to 40 ms), and handled in one turn they stalled hooks and output for every flight.
 */
export const WS_OPTIONS = {
  noServer: true,
  maxPayload: 1024 * 1024,
  allowSynchronousEvents: false,
} as const;

export function attachWebSocket(
  server: http.Server,
  allow: (req: http.IncomingMessage, pathname: string) => SocketGrant | null,
  services: Services,
): void {
  const { registry, resume, notes, missions } = services;
  const wss = new WebSocketServer(WS_OPTIONS);

  server.on('upgrade', (req, socket, head) => {
    // Node hands the socket over with no error listener, and nothing here is in a request
    // handler's catch: a throw or a socket error would be uncaught and end every flight. Anyone
    // on this PC can send an upgrade without the token, so neither may happen.
    socket.on('error', () => {});
    let grant: SocketGrant | null = null;
    try {
      const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
      grant = allow(req, pathname);
    } catch {
      // A request target that is not a URL ("//") is refused like any other.
    }
    if (!grant) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    const granted = grant;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const connId = `w${++connections}`;
      trace.info('ws', 'open', { connId }, { phone: granted.viewer === true });
      let revoked = false;
      const closed = granted.opened?.(() => {
        // At once (#689): a closing socket still hands over what arrives until the other side
        // agrees, which a removed device need not do.
        revoked = true;
        registry.detachAll(sub);
        ws.close(4401, 'removed');
        setTimeout(() => ws.terminate(), 1000).unref();
      });
      // A client that stops reading misses terminal output instead of filling the daemon's
      // memory; attaching again once it has caught up sends the snapshot that replaces it.
      const gate = outputGate(ws, (flightId) => registry.attach(flightId, sub));
      const sub: Subscriber = {
        send: (msg: ServerMessage) => {
          // What a connected app may do is for the PC alone.
          if (!granted.viewer || msg.type !== 'app-acts') gate.send(msg);
        },
        ...(granted.viewer ? { viewer: true } : {}),
      };
      ws.on('message', (raw) => {
        if (revoked) return;
        const msg = parseMessage(ClientMessage, raw.toString());
        if (!msg) {
          trace.info('ws', 'invalid message', { connId }, { size: raw.toString().length });
          sub.send({ type: 'error', message: 'invalid message' });
          return;
        }
        if (msg.type === 'input' || msg.type === 'resize') {
          trace.trace('ws', msg.type, { connId, flightId: msg.flightId }, () => ({ ...msg }));
        } else {
          trace.debug('ws', msg.type, { connId }, () => ({ ...msg }));
        }
        try {
          if (!QUIET.has(msg.type)) granted.acted?.(msg.type);
          loopTime.time(`window ${msg.type}`, () =>
            handleClientMessage(registry, missions, sub, msg),
          );
          // Enter in a tile, or a launch's prompt sent by hand: the user's own.
          if ((msg.type === 'input' && /[\r\n]/.test(msg.data)) || msg.type === 'send-prompt') {
            services.repeat.userActed(msg.flightId);
          }
          if (msg.type === 'detach') gate.forget(msg.flightId);
          // The board says so while flights are not being saved for resume.
          if (msg.type === 'subscribe-flights' && resume.unsaved()) {
            sub.send({ type: 'resume-unsaved', unsaved: true });
          }
          if (msg.type === 'subscribe-flights') {
            for (const [constellationId, list] of notes.all()) {
              sub.send({ type: 'board-notes', constellationId, notes: list });
            }
            // Sent even when empty, so a window knows the list has arrived (a restored mission
            // tab waits for it before saying its mission is gone).
            sub.send({ type: 'missions', missions: missionList(services) });
            sub.send({ type: 'permissions', permissions: services.permissions.flightCards() });
            sub.send({ type: 'questions', questions: services.questions.cards() });
            sub.send({ type: 'usage', usage: services.usage.usage() });
            sub.send({ type: 'sign-in', state: services.signIn.state() });
            sub.send({ type: 'assistant-asks', asks: services.asks.cards() });
            sub.send({ type: 'assistant-level', state: services.assistant.state() });
            sub.send({ type: 'assistant-repeat', state: services.repeat.state() });
            sub.send({ type: 'daemon-errors', unseen: services.errorLog.unseen() });
            sub.send({ type: 'recording', state: services.recording.state() });
            const { acts } = services.apps;
            if (acts.offered) sub.send({ type: 'app-acts', state: acts.state() });
          }
        } catch (err) {
          // One flight's failure must never take down the daemon and every other flight.
          if (!(err instanceof FlightError))
            console.error(
              `daemon: websocket message ${msg.type}${'flightId' in msg ? ` for flight ${msg.flightId}` : ''} failed:`,
              err,
            );
          sub.send({ type: 'error', message: errorText(err) });
        }
      });
      // ws closes the socket itself on a bad frame (too large, not UTF-8), then reports it here.
      // Unheard, the error would be thrown and end the daemon.
      ws.on('error', (err) => console.error('daemon: websocket closed on an error:', err.message));
      ws.on('close', (code) => {
        trace.info('ws', 'close', { connId }, { code });
        closed?.();
        gate.dispose();
        registry.detachAll(sub);
      });
    });
  });
}
