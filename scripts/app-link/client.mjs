// A small client for FlightDirector's Connected apps (docs/SPEC.md, Connected apps; #691), as an
// app would write it: only Node's own modules, nothing of FlightDirector. The daemon's tests use
// it, and an app's author can read or copy it.
//
//   node scripts/app-link/client.mjs pair <port>             prints the six digits, then its key
//   node scripts/app-link/client.mjs look <port> <id>        reads its key from stdin, then prints what comes
import {
  createHash,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const HEAD = Buffer.from('302a300506032b656e032100', 'hex');
const sha256 = (...parts) => parts.reduce((h, p) => h.update(p), createHash('sha256')).digest();
const hmac = (key, ...parts) =>
  parts.reduce((h, p) => h.update(p), createHmac('sha256', key)).digest();
const b64 = (bytes) => bytes.toString('base64url');
const unb64 = (text) => Buffer.from(text, 'base64url');

/** Of the messages of these types the first; the others wait for who asks for them. */
const fits = (type, m) => !type || (Array.isArray(type) ? type.includes(m.type) : m.type === type);

/** A connection with the key of `identity`: send(object), next(type?), socket, closed. */
export function connect(port, identity, key, more = {}) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: '127.0.0.1',
      port,
      ciphers: 'ECDHE-PSK-CHACHA20-POLY1305',
      minVersion: 'TLSv1.2',
      maxVersion: 'TLSv1.2',
      ecdhCurve: 'X25519',
      checkServerIdentity: () => undefined,
      pskCallback: () => ({ psk: key, identity }),
      ...more,
    });
    const got = [];
    const wanted = [];
    let closed = false;
    let text = '';
    const settle = () => {
      for (const want of [...wanted]) {
        const at = got.findIndex((m) => fits(want.type, m));
        if (at === -1 && !closed) continue;
        wanted.splice(wanted.indexOf(want), 1);
        want.resolve(at === -1 ? null : got.splice(at, 1)[0]);
      }
    };
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      text += chunk;
      const lines = text.split('\n');
      text = lines.pop();
      for (const line of lines) got.push(JSON.parse(line));
      settle();
    });
    socket.on('error', reject);
    socket.on('close', () => {
      closed = true;
      settle();
      reject(new Error('closed'));
    });
    socket.once('secureConnect', () => {
      socket.disableRenegotiation();
      resolve({
        socket,
        send: (message) => socket.write(`${JSON.stringify(message)}\n`),
        /** The next message, of `type` (or one of several) if given; null once the connection has closed. */
        next: (type) =>
          new Promise((done) => {
            wanted.push({ type, resolve: done });
            settle();
          }),
      });
    });
  });
}

/**
 * Pair, as far as the app can tell. The digits prove the app to FlightDirector, not the other way
 * around: a program that listens in its place could say "done" to any app. So an app must ask the
 * user whether FlightDirector itself lists it as connected, before it trusts what comes.
 *
 * `show` gets the six digits for the user to type in FlightDirector. Resolves to the app's
 * id and key, or null when it did not pair. `note` gets the values both sides worked out, for a
 * recording (record.mjs).
 */
export async function pair(port, app, show, note = () => {}) {
  const link = await connect(port, 'pairing-1', Buffer.alloc(32));
  const keys = generateKeyPairSync('x25519');
  const pub = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(HEAD.length);
  const nonce = randomBytes(32);
  const commit = sha256('fd-app-pair-commit-1', pub, nonce);
  link.send({ type: 'pair.commit', link: 1, app, commit: b64(commit) });
  const reply = await link.next('pair.reply');
  if (!reply) return null;
  link.send({ type: 'pair.open', pub: b64(pub), nonce: b64(nonce) });
  const other = unb64(reply.pub);
  const shared = diffieHellman({
    privateKey: keys.privateKey,
    publicKey: createPublicKey({ key: Buffer.concat([HEAD, other]), format: 'der', type: 'spki' }),
  });
  const transcript = sha256('fd-app-pair-1', pub, nonce, other, unb64(reply.nonce));
  const key = Buffer.from(hkdfSync('sha256', shared, transcript, 'fd-app-link-1', 32));
  const number = sha256('digits', transcript).readUInt32BE(0) % 1_000_000;
  const digits = String(number).padStart(6, '0');
  const secret = keys.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  note({
    appSecret: b64(secret),
    shared: b64(shared),
    transcript: b64(transcript),
    digits,
    key: b64(key),
  });
  show(digits);
  const done = await link.next('pair.done');
  if (!done) return null;
  if (!timingSafeEqual(unb64(done.mac), hmac(key, 'flightdirector', unb64(done.appId)))) {
    link.socket.destroy();
    return null;
  }
  link.send({ type: 'pair.ok', mac: b64(hmac(key, 'app')) });
  await link.next('none');
  return { id: done.appId, key };
}

/** Say hello; resolves to the connection and FlightDirector's hello (or what it sent instead). */
export async function hello(port, id, key, app, links = [1]) {
  const link = await connect(port, id, key);
  link.send({ type: 'hello', links, name: app, version: '1.0.0' });
  return { ...link, hello: await link.next() };
}

/**
 * Pass on the user's spoken answer to a card, by the id of its wait on the board: `what` is
 * { do: 'allow' }, { do: 'deny', note? }, or { do: 'pick', answers }, with the words that were
 * heard. Resolves to 'done', 'gone', 'off', 'click', or 'unfit'; null when the connection broke:
 * then the same answer may be sent once more after the next hello.
 */
export async function answer(link, card, what, heard, voice = 'off') {
  link.send({ type: 'answer', card, heard, voice, ...what });
  return (await link.next('answered'))?.result ?? null;
}

/**
 * Pass on what the user asked for by voice (#716): `what` is { do: 'tell', flight, text },
 * { do: 'start', folder, text? }, { do: 'stop', flight }, { do: 'end', flight }, or
 * { do: 'undo', of }, where `of` is the id of the message or start to take back. `id` is new for
 * each. Resolves to { result, say, flight }, and `say` is to be read out; null when the connection
 * broke: then the same may be sent once more, with the same id, after the next hello.
 */
export async function steer(link, id, what, heard, voice = 'off') {
  link.send({ type: 'steer', id, heard, voice, ...what });
  for (;;) {
    const reply = await link.next('steered');
    if (!reply) return null;
    // Another one can be done first.
    if (reply.id === id) return { result: reply.result, say: reply.say, flight: reply.flight };
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [what, port, id] = process.argv.slice(2);
  if (what === 'pair') {
    const paired = await pair(Number(port), 'Test client', (digits) =>
      console.log(`Type these digits in FlightDirector: ${digits}`),
    );
    console.log(paired ? `Paired. ${paired.id} ${b64(paired.key)}` : 'It did not pair.');
  } else if (what === 'look') {
    // Not an argument: any program can read another's arguments.
    const [key] = await once(createInterface({ input: process.stdin }), 'line');
    const link = await hello(Number(port), id, unb64(key.trim()), 'Test client');
    console.log(JSON.stringify(link.hello));
    for (let m = await link.next(); m; m = await link.next()) {
      if (m.type === 'ping') link.send({ type: 'pong' });
      else console.log(JSON.stringify(m));
    }
  } else console.log('pair <port>, or look <port> <id>');
}
