// Record exchanges between the reference client and FlightDirector's own listener, for an app's
// tests (docs/SPEC.md, Connected apps; #691): every line both ways, and the keys, digits, and MACs
// that belong to them, all made up for the recording. Run `pnpm build` first.
//
//   node scripts/app-link/record.mjs <file.json>
import { writeFileSync } from 'node:fs';
import tls from 'node:tls';
import { hello, pair } from './client.mjs';
import { standIn } from './stand-in.mjs';

const file = process.argv[2];
if (!file) {
  console.error('Give the file to write.');
  process.exit(1);
}

/** Every line of the connections made while `act` runs. */
async function recorded(act) {
  const lines = [];
  const real = tls.connect;
  tls.connect = (...args) => {
    const socket = real(...args);
    const write = socket.write.bind(socket);
    socket.write = (text, ...more) => {
      lines.push({ from: 'app', line: String(text).trimEnd() });
      return write(text, ...more);
    };
    // A long line comes in several pieces.
    let text = '';
    socket.on('data', (chunk) => {
      const parts = (text + chunk).split('\n');
      text = parts.pop();
      for (const line of parts) lines.push({ from: 'flightdirector', line });
    });
    return socket;
  };
  try {
    return { result: await act(), lines };
  } finally {
    tls.connect = real;
  }
}

const it = await standIn();
await it.apps.startPairing();
let values;
const pairing = await recorded(() =>
  pair(
    it.port(),
    'Test client',
    (digits) => void it.digits(digits),
    (v) => {
      values = v;
    },
  ),
);
const { id, key } = pairing.result;
const looking = await recorded(async () => {
  const link = await hello(it.port(), id, key, 'Test client');
  link.send({ type: 'ping' });
  await link.next('pong');
  await link.next('board');
  for (let step = 0; step < 5; step++) {
    it.next();
    await link.next('board');
  }
  link.send({ type: 'detail', id: 'd-1', flight: 'f-1' });
  await link.next('detail');
  link.send({ type: 'show', flight: 'f-1' });
  await it.apps.remove(id);
  await link.next('closing');
});
await it.apps.dispose('quit');
writeFileSync(
  file,
  `${JSON.stringify(
    {
      about: 'Made-up exchanges with connected apps, link 1. Bytes are base64url without padding.',
      pairing: { identity: 'pairing-1', values, lines: pairing.lines },
      looking: { identity: id, key: values.key, lines: looking.lines },
    },
    null,
    2,
  )}\n`,
);
console.log(`Written: ${file}`);
