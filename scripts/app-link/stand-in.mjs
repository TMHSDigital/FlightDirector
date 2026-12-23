// FlightDirector's own listener for connected apps (docs/SPEC.md, Connected apps; #691) without
// FlightDirector: for whoever writes an app, to try their side against. It runs the daemon's code
// from its build, so run `pnpm build` first. It keeps nothing on disk, starts no flight, and the
// digits are typed here, since there is no window and no keyboard check.
//
//   node scripts/app-link/stand-in.mjs    prints one JSON line with its port, then reads commands:
//     pair              open pairing for an app
//     digits <6 digits> what the app shows
//     remove | off | on | quit
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { AppsService } from '../../packages/daemon/dist/apps.js';

/** The service with a stand-in for Electron main: `typed` is what the digits count as. */
export async function standIn() {
  const kept = {};
  let typed = '';
  const apps = new AppsService({
    file: null,
    linkFile: null,
    host: {
      keys: async () => ({ ...kept }),
      keep: async (app, key) => {
        kept[app] = key;
        return true;
      },
      forget: async (app) => delete kept[app],
      watch: async () => true,
      count: async () => true,
      typed: async () => ({ digits: typed, madeUp: false }),
    },
    version: '0.0.0',
  });
  await apps.load();
  await apps.setOn(true);
  return {
    apps,
    port: () => apps.port,
    digits: async (text) => {
      // A script can be quicker than the app's last message; a person is not.
      for (let i = 0; i < 40 && apps.state().pairing && !apps.state().pairing.app; i++) {
        await sleep(50);
      }
      typed = text;
      return apps.digits(text);
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const it = await standIn();
  const say = (message) => console.log(JSON.stringify(message));
  it.apps.onChange(() => say({ state: it.apps.state() }));
  say({ port: it.port() });
  for await (const line of createInterface({ input: process.stdin })) {
    const [what, given = ''] = line.trim().split(/\s+/);
    try {
      if (what === 'pair') await it.apps.startPairing();
      else if (what === 'digits') say({ refused: await it.digits(given) });
      else if (what === 'remove') {
        for (const app of it.apps.state().apps) await it.apps.remove(app.id);
      } else if (what === 'off' || what === 'on') {
        await it.apps.setOn(what === 'on');
        say({ port: it.port() });
      } else if (what === 'quit') break;
      else say({ error: 'pair, digits <6 digits>, remove, off, on, or quit' });
    } catch (err) {
      say({ error: err.message });
    }
  }
  await it.apps.dispose('quit');
}
