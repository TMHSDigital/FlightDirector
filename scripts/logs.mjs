// pnpm logs: read the detailed trace (docs/SPEC.md, Detailed logging, #406) as a timeline.
//
//   pnpm logs                         the newest run, every event
//   pnpm logs --flight <id>           one flight's events (any id: --mission, --card, --id)
//   pnpm logs --c flights             one part of the app (flights, hooks, http, ws, cards, tools...)
//   pnpm logs --since 10m             from 10 minutes ago (or 2h, or a time: local, as printed)
//   pnpm logs --level info            only events at info (or debug)
//
// Times are the PC's local time, in and out (#454).
//   pnpm logs --run all               every run kept, not only the newest
//   pnpm logs --dir <folder>          another logs folder; FD_PROFILE=dev reads the dev app's
//
// It only reads. The trace is in %APPDATA%\FlightDirector\logs\trace-<run start>.jsonl.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The filters and the timeline line, shared with the app's own viewer (#520). Node loads the
// TypeScript as it is (type stripping), so this needs no build.
import {
  checkFilters,
  formatLine,
  matches,
  parseTraceLine,
  sinceMs,
  TRACE_FILE,
  traceFiles,
} from '../packages/shared/src/trace-read.ts';

export { checkFilters, formatLine, matches, sinceMs };

/** The command line as filters: --name value pairs. */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z]+)$/.exec(argv[i]);
    if (m && argv[i + 1] !== undefined) out[m[1]] = argv[++i];
  }
  return out;
}

/**
 * The logs folder to read: --dir, else the app's data folder, the dev profile's when FD_PROFILE
 * holds a name the dev app would take (devProfileFolder in apps/desktop/src/checks.ts); any other
 * value is ignored, as the app ignores it.
 */
export function logsDir(f, env = process.env) {
  if (f.dir) return f.dir;
  const profile = env.FD_PROFILE;
  const name =
    profile && /^[a-z0-9-]{1,32}$/i.test(profile) ? `FlightDirector-${profile}` : 'FlightDirector';
  return path.join(env.APPDATA ?? '', name, 'logs');
}

function main() {
  const checked = checkFilters(parseArgs(process.argv.slice(2)));
  if (checked.error) {
    console.error(checked.error);
    process.exit(1);
  }
  const f = checked.filters;
  const dir = logsDir(f);
  let files;
  try {
    files = readdirSync(dir).filter((n) => TRACE_FILE.test(n));
  } catch {
    console.error(`No logs folder at ${dir}.`);
    process.exit(1);
  }
  if (files.length === 0) {
    console.error(`No trace in ${dir}. Turn on detailed logging in Settings, Logs.`);
    process.exit(1);
  }
  const chosen = traceFiles(files, f.run);
  // Which app's trace this is: a dev profile left set in the shell reads the dev app's.
  console.error(`Reading ${dir}`);
  let shown = 0;
  for (const name of chosen) {
    if (f.run === 'all') console.log(`--- ${name}`);
    for (const text of readFileSync(path.join(dir, name), 'utf8').split('\n')) {
      const line = parseTraceLine(text);
      if (!line || !matches(line, f)) continue;
      console.log(formatLine(line));
      shown++;
    }
  }
  if (shown === 0) console.error('No event matches.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
