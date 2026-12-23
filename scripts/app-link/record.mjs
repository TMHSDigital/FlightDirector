// Record exchanges between the reference client and FlightDirector's own listener, for an app's
// tests (docs/SPEC.md, Connected apps; #691): every line both ways, and the keys, digits, and MACs
// that belong to them, all made up for the recording. Run `pnpm build` first.
//
//   node scripts/app-link/record.mjs <file.json>           pairing and looking
//   node scripts/app-link/record.mjs <file.json> acting    pairing and acting, as if it were offered
//   node scripts/app-link/record.mjs <file.json> break     the same, a break, and going on after it
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import tls from 'node:tls';
import { askToAct, hello, pair, resumeActing } from './client.mjs';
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

const what = process.argv[3] ?? 'looking';
if (!['looking', 'acting', 'break'].includes(what)) {
  console.error('Record looking, acting, or break.');
  process.exit(1);
}
const acting = what !== 'looking';
const it = await standIn({ acting });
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
let grant;
/** Say hello and get one Allow. */
const allowed = async () => {
  const link = await hello(it.port(), id, key, 'Test client');
  const first = await link.next('board');
  let answered;
  const may = await askToAct(
    link,
    (digits) => {
      answered = it.allow(digits);
    },
    (v) => {
      grant = v;
    },
  );
  await answered;
  return { link, first, may };
};
/** One Allow, each act once, a permission's id sent as a question's, no press, and the end. */
const acts = async () => {
  const { link, first, may } = await allowed();
  const { startedAt } = first.flights[0];
  const flight = 'f-1';
  await may.act({ do: 'prompt', flight, rev: first.flights[0].rev, text: 'fix the tests' });
  await may.act({ do: 'start', folder: first.folders[0].id, name: 'api', text: null });
  it.next();
  const asks = await link.next('board');
  const { rev } = asks.flights[0];
  await may.act({ do: 'answer', flight, rev, wait: 'w-1', answers: [{ picks: [0] }] });
  it.next();
  const next = await link.next('board');
  const answer = { do: 'answer', flight, rev: next.flights[0].rev, wait: 'w-2' };
  await may.act({ ...answer, answers: [{ picks: [1] }] });
  it.pressing(false);
  await may.act({ do: 'stop', flight, startedAt });
  it.pressing(true);
  await may.act({ do: 'stop', flight, startedAt });
  may.end();
  await link.next('acts');
  link.socket.destroy();
};
/** One Allow, a prompt, and the connection breaks before its answer comes. */
let held;
const PROMPT = { id: 'prompt-1', do: 'prompt', flight: 'f-1', text: 'fix the tests' };
const breaks = async () => {
  const { link, first, may } = await allowed();
  held = may.grant;
  it.takes(500);
  void may.act({ ...PROMPT, rev: first.flights[0].rev });
  while (it.acted.length === 0) await sleep(20);
  link.socket.destroy();
  while (it.apps.state().apps[0].connected) await sleep(20);
  await sleep(600);
  it.takes(0);
};
/** A new connection goes on with it: what became of the prompt, one more act, and the end. */
let again;
const goesOn = async () => {
  const link = await hello(it.port(), id, key, 'Test client');
  const board = await link.next('board');
  const may = await resumeActing(link, held, (v) => {
    again = v;
  });
  await may.look(PROMPT.id);
  await may.act({ do: 'stop', flight: 'f-1', startedAt: board.flights[0].startedAt });
  may.end();
  await link.next('acts');
  link.socket.destroy();
};
const look = async () => {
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
};
const second = await recorded({ looking: look, acting: acts, break: breaks }[what]);
const third = what === 'break' ? await recorded(goesOn) : null;
await it.apps.dispose('quit');
writeFileSync(
  file,
  `${JSON.stringify(
    {
      about: 'Made-up exchanges with connected apps, link 1. Bytes are base64url without padding.',
      pairing: { identity: 'pairing-1', values, lines: pairing.lines },
      ...(acting
        ? { acting: { identity: id, key: values.key, values: grant, lines: second.lines } }
        : { looking: { identity: id, key: values.key, lines: second.lines } }),
      ...(third && {
        resumed: { identity: id, key: values.key, values: again, lines: third.lines },
      }),
    },
    null,
    2,
  )}\n`,
);
console.log(`Written: ${file}`);
