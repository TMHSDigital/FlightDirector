// The packaged app must not let another program open Node's debugger on it (docs/SPEC.md,
// Connected apps, Acting; #691): a debugger can do all that FlightDirector can. Run by
// scripts/package.mjs with the packaged FlightDirector.exe. It only starts that exe as plain
// Node, as the daemon runs, so no window opens and no data is touched.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const exe = process.argv[2];
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
delete env.NODE_OPTIONS;
const fail = (why) => {
  console.error(`A debugger can be opened on the packaged app: ${why}`);
  process.exit(1);
};

// On the app itself, at its start or later: Electron's EnableNodeCliInspectArguments fuse, the
// fourth, must be off in the exe ('0'). The fuses stand behind this mark: a version, their number,
// and one character each. The exe run as plain Node does not heed it, but whoever starts that has
// only their own process.
const MARK = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
const file = readFileSync(exe);
const at = file.indexOf(MARK);
if (at === -1) fail('its fuses were not found');
const fuses = file.subarray(
  at + MARK.length + 2,
  at + MARK.length + 2 + file[at + MARK.length + 1],
);
if (String.fromCharCode(fuses[3]) !== '0') fail('the fuse for --inspect is on');

// On the daemon while it runs, by any program of the user's. The same without the daemon's flag must
// open one, or this would prove nothing.
const LIVE = `setInterval(() => process.stdout.write(String(require('node:inspector').url()) + '\\n'), 100)`;
const opened = (args) =>
  new Promise((resolve) => {
    const child = spawn(exe, [...args, '-e', LIVE], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    let asked = false;
    const done = (is) => {
      clearTimeout(timer);
      child.kill();
      resolve(is);
    };
    const timer = setTimeout(() => done(false), 6000);
    child.on('error', () => done(false));
    child.stdout.on('data', (text) => {
      if (String(text).includes('ws://')) return done(true);
      if (asked) return;
      asked = true;
      try {
        process._debugProcess(child.pid);
      } catch {
        // It does not listen for this at all.
      }
    });
  });
if (await opened(['--disable-sigusr1'])) fail('it was opened while the daemon ran');
console.log(
  (await opened([]))
    ? 'No debugger opens on the daemon; without its flag one does.'
    : 'No debugger opens on the daemon, with its flag or without.',
);
