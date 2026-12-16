// For stderr.test.ts: logs steadily to stderr after unblockStderr, and prints on stdout the
// longest gap its event loop saw.
import { flushStderr, unblockStderr } from './stderr.ts';

unblockStderr();
let last = performance.now();
let worst = 0;
setInterval(() => {
  const now = performance.now();
  worst = Math.max(worst, now - last - 10);
  last = now;
}, 10);
const line = `${'x'.repeat(200)}\n`;
let rounds = 0;
const logging = setInterval(() => {
  for (let i = 0; i < 50; i++) process.stderr.write(line);
  rounds += 1;
  if (rounds < 50) return;
  clearInterval(logging);
  process.stdout.write(`${Math.round(worst)}\n`, () => {
    void flushStderr(3000).then(() => process.exit(0));
  });
}, 50);
