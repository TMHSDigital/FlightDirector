// The listener for connected apps (docs/SPEC.md, Connected apps; #691): on 127.0.0.1 only, TLS with
// a key both sides share, and one JSON object on each line. No HTTP and no WebSocket, so no web
// page can reach it. Who a connection is follows from its key alone.
import { constants } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { MAX_APP_LINE, MAX_APP_REPLY } from '@fd/shared';

const CIPHER = 'ECDHE-PSK-CHACHA20-POLY1305';
export const APP_TLS = {
  ciphers: CIPHER,
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2',
  ecdhCurve: 'X25519',
} as const;

const MINUTE = 60_000;
const MAX_FAILED = 10;
const MAX_LINES = 30;
/** Connections that have not shown a key yet. More are not taken. */
const MAX_UNKNOWN = 16;
const HANDSHAKE_MS = 5000;
/** What may wait to be read by an app before it counts as gone. */
const MAX_WAITING = 4 * MAX_APP_REPLY;

/** One connection of an app that has shown its key. */
export interface AppSocket {
  readonly identity: string;
  send(message: unknown): void;
  /** Send this last, and close. */
  end(message?: unknown): void;
  destroy(): void;
  onLine: (json: unknown) => void;
  onClose: () => void;
}

export interface AppServerOptions {
  /** The key of an identity, or null for one that is not taken now. */
  keyOf(identity: string): Buffer | null;
  onConnection(socket: AppSocket): void;
  /** A connection that showed no right key, or was not taken at all. */
  onRefused?(): void;
  /** Milliseconds that only go forward. */
  now?: () => number;
}

export class AppServer {
  readonly #options: AppServerOptions;
  readonly #now: () => number;
  readonly #sockets = new Set<net.Socket>();
  #tcp: net.Server | null = null;
  #failed: number[] = [];
  #blockedUntil = 0;

  constructor(options: AppServerOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => performance.now());
  }

  /** Listen on a port the system picks. */
  listen(): Promise<number> {
    const identities = new WeakMap<net.Socket, string>();
    const unknown = new Set<net.Socket>();
    const secure = tls.createServer({
      ...APP_TLS,
      handshakeTimeout: HANDSHAKE_MS,
      secureOptions: constants.SSL_OP_NO_TICKET | constants.SSL_OP_NO_RENEGOTIATION,
      pskCallback: (socket, identity) => {
        const key = this.#options.keyOf(identity);
        if (key) identities.set(socket as net.Socket, identity);
        return key;
      },
    });
    secure.on('tlsClientError', (_err, socket) => {
      socket.destroy();
      this.#handshakeFailed();
    });
    secure.on('secureConnection', (socket) => {
      const identity = identities.get(socket);
      if (identity === undefined) {
        socket.destroy();
        return;
      }
      this.#sockets.add(socket);
      socket.on('close', () => this.#sockets.delete(socket));
      this.#options.onConnection(this.#wrap(socket, identity));
    });
    const tcp = net.createServer((socket) => {
      socket.on('error', () => {});
      // From elsewhere in 127/8 it could share a port with another program, and pass for it.
      const elsewhere = socket.remoteAddress !== '127.0.0.1';
      if (elsewhere || this.#now() < this.#blockedUntil || unknown.size >= MAX_UNKNOWN) {
        socket.destroy();
        this.#options.onRefused?.();
        return;
      }
      unknown.add(socket);
      this.#sockets.add(socket);
      const known = setTimeout(() => unknown.delete(socket), HANDSHAKE_MS + 1000);
      socket.on('close', () => {
        clearTimeout(known);
        unknown.delete(socket);
        this.#sockets.delete(socket);
      });
      secure.emit('connection', socket);
    });
    this.#tcp = tcp;
    return new Promise((resolve, reject) => {
      tcp.once('error', reject);
      tcp.listen(0, '127.0.0.1', () => resolve((tcp.address() as net.AddressInfo).port));
    });
  }

  /** It takes no one now, after too many failed handshakes. */
  get blocked(): boolean {
    return this.#now() < this.#blockedUntil;
  }

  close(): void {
    this.#tcp?.close();
    this.#tcp = null;
    for (const socket of this.#sockets) socket.destroy();
  }

  #handshakeFailed(): void {
    this.#options.onRefused?.();
    const now = this.#now();
    this.#failed = [...this.#failed.filter((at) => now - at < MINUTE), now];
    if (this.#failed.length < MAX_FAILED) return;
    this.#failed = [];
    this.#blockedUntil = now + MINUTE;
  }

  #wrap(socket: tls.TLSSocket, identity: string): AppSocket {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let waiting: Buffer[] = [];
    let size = 0;
    let times: number[] = [];
    socket.disableRenegotiation();
    socket.on('error', () => {});
    const self: AppSocket = {
      identity,
      send: (message) => {
        if (!socket.writable) return;
        socket.write(`${JSON.stringify(message)}\n`);
        if (socket.writableLength > MAX_WAITING) socket.destroy();
      },
      end: (message) => {
        if (message !== undefined) self.send(message);
        self.onLine = () => {};
        socket.end();
        setTimeout(() => socket.destroy(), 1000).unref();
      },
      destroy: () => socket.destroy(),
      onLine: () => {},
      onClose: () => {},
    };
    const line = (bytes: Buffer) => {
      const now = this.#now();
      times = [...times.filter((at) => now - at < 1000), now];
      if (times.length > MAX_LINES) throw new Error('too many lines');
      self.onLine(JSON.parse(decoder.decode(bytes)));
    };
    socket.on('data', (chunk: Buffer) => {
      try {
        let rest = chunk;
        for (let at = rest.indexOf(10); at !== -1; at = rest.indexOf(10)) {
          if (size + at > MAX_APP_LINE) throw new Error('line too long');
          const whole = Buffer.concat([...waiting, rest.subarray(0, at)]);
          waiting = [];
          size = 0;
          rest = rest.subarray(at + 1);
          line(whole);
          if (socket.destroyed) return;
        }
        size += rest.length;
        if (size > MAX_APP_LINE) throw new Error('line too long');
        if (rest.length > 0) waiting.push(Buffer.from(rest));
      } catch {
        // Not one JSON object on a line, or too much of it: nothing more is read from it.
        socket.destroy();
      }
    });
    socket.on('close', () => self.onClose());
    return self;
  }
}
