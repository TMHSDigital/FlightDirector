// pnpm demo:load [counts]: how many flights at once the app handles, with the stand-in claude.
// For each count (default 10 25 50), it starts an isolated instance, starts that many flights as
// saved launches of at most 25 each (each flight in its own git repo, running the "load" scenario: 20 tool steps a
// second apart, with the hooks Claude Code posts), and reports how long until every flight is
// working and then done, the memory of the whole process tree, the page's long tasks (its main
// thread blocked 50 ms or more), and the DevTools round trip while they run. Windows only. Run `pnpm build` first.
// The stand-in uses far less memory than real Claude Code, so the totals here are the app's own
// cost plus a light process per flight, not what real sessions need.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { button, DEMO_PORT, sleep, withDemo } from './lib.mjs';

if (process.platform !== 'win32') {
  console.log('pnpm demo:load runs on Windows only; skipped.');
  process.exit(0);
}

const counts = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => Number.isInteger(n) && n > 0);
const SCENARIO_SECONDS = 20;
const PER_LAUNCH = 25;

// Counts and remembers each flight row's statuses, and the page's longest gap between frames.
const WATCH = `(() => {
  const statuses = ['starting', 'idle', 'working', 'needs-you', 'done', 'exited', 'error'];
  window.__seen = {};
  const note = () => {
    for (const r of document.querySelectorAll('.flight-row')) {
      const name = r.querySelector('.name')?.textContent.trim();
      const status = statuses.find((s) => r.classList.contains('row-' + s));
      if (!name || !status) continue;
      (window.__seen[name] ??= new Set()).add(status);
    }
  };
  new MutationObserver(note).observe(document.body, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['class'],
  });
  // Long tasks (50 ms or more on the page's main thread) are reported even when the window is
  // not in front, unlike frames.
  window.__long = { max: 0, total: 0 };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      window.__long.max = Math.max(window.__long.max, e.duration);
      window.__long.total += e.duration;
    }
  }).observe({ type: 'longtask' });
})()`;
const countSeen = (status) =>
  `Object.values(window.__seen).filter((s) => s.has(${JSON.stringify(status)})).length`;

/** Working-set bytes and process count of `pid` and everything under it. */
function treeMemory(pid) {
  const out = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)" }',
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  const rows = out
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/).map(Number));
  const children = new Map();
  for (const [id, parent] of rows) children.set(parent, [...(children.get(parent) ?? []), id]);
  const size = new Map(rows.map(([id, , ws]) => [id, ws]));
  let bytes = 0;
  let count = 0;
  for (const queue = [pid]; queue.length > 0; ) {
    const id = queue.pop();
    bytes += size.get(id) ?? 0;
    count++;
    queue.push(...(children.get(id) ?? []));
  }
  return { mb: Math.round(bytes / 1024 / 1024), count };
}

async function run(n) {
  const names = Array.from({ length: n }, (_, i) => `load-${String(i + 1).padStart(3, '0')}`);
  const launches = (repo) => {
    // Each flight its own repo, named load so the stand-in runs the load scenario.
    const flights = names.map((name) => {
      const dir = path.join(repo('load'), name, 'load');
      mkdirSync(path.join(dir, 'src'), { recursive: true });
      writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
      execFileSync('git', ['init', '-q', '-b', 'main', '--template=', dir]);
      execFileSync('git', ['-C', dir, 'add', '-A']);
      execFileSync('git', [
        '-C',
        dir,
        '-c',
        'user.name=Load',
        '-c',
        'user.email=load@example.com',
        'commit',
        '-q',
        '-m',
        'init',
      ]);
      return { name, repoPath: dir, prompt: 'Do the task' };
    });
    // A saved launch holds at most 32 flights: larger counts are several launches, started in turn.
    const launchList = [];
    for (let i = 0; i < flights.length; i += PER_LAUNCH) {
      launchList.push({
        name: `Load ${launchList.length + 1}`,
        flights: flights.slice(i, i + PER_LAUNCH),
      });
    }
    return launchList;
  };
  return withDemo(DEMO_PORT + 2, { launches }, async (cdp, demo) => {
    const idle = treeMemory(demo.pid);
    await cdp.js(WATCH);
    const start = Date.now();
    for (let i = 1; i <= Math.ceil(n / PER_LAUNCH); i++) {
      // The saved launches are disabled while one is starting, as for a user.
      await cdp.waitFor(
        "![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Launching...')",
        'the previous launch to start',
        60000 + n * 2000,
      );
      await cdp.click(button(`Load ${i}`), `the Load ${i} saved launch`);
    }
    const limit = (SCENARIO_SECONDS + 60 + n) * 1000;
    // On a timeout, say how many rows there are and each one's latest status.
    const where = () =>
      cdp.js(`(() => {
        const rows = [...document.querySelectorAll('.flight-row')];
        const now = {};
        for (const r of rows) {
          const s = [...r.classList].find((c) => c.startsWith('row-')) ?? 'none';
          now[s] = (now[s] ?? 0) + 1;
        }
        return JSON.stringify({ rows: rows.length, now, everWorking: ${countSeen('working')} });
      })()`);
    const wait = async (expression, label) => {
      try {
        await cdp.waitFor(expression, label, limit);
      } catch (err) {
        throw new Error(`${err.message} ${await where().catch(() => '')}`);
      }
    };
    await wait(`${countSeen('working')} === ${n}`, `all ${n} working`);
    const working = (Date.now() - start) / 1000;
    // Half way through the run: memory and the DevTools round trip while every flight streams.
    await sleep(Math.max(0, SCENARIO_SECONDS * 500 - (Date.now() - start - working * 1000)));
    const busy = treeMemory(demo.pid);
    const trips = [];
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      await cdp.js('1');
      trips.push(performance.now() - t);
    }
    await wait(`${countSeen('done')} === ${n}`, `all ${n} done`);
    const done = (Date.now() - start) / 1000;
    const long = await cdp.js('window.__long');
    return {
      n,
      working: working.toFixed(1),
      done: done.toFixed(1),
      idleMb: idle.mb,
      busyMb: busy.mb,
      perFlightMb: Math.round((busy.mb - idle.mb) / n),
      processes: busy.count,
      longestTaskMs: Math.round(long.max),
      blockedMs: Math.round(long.total),
      roundTripMs: Math.round(Math.max(...trips)),
    };
  });
}

const results = [];
for (const n of counts.length > 0 ? counts : [10, 25, 50]) {
  console.log(`\n${n} flights...`);
  try {
    const r = await run(n);
    console.log(r);
    results.push(r);
  } catch (err) {
    console.error(`${n} flights failed: ${err.message}`);
    results.push({ n, failed: err.message });
    break;
  }
}
console.log(`\nScenario: ${SCENARIO_SECONDS} s of work per flight.`);
console.table(results);
