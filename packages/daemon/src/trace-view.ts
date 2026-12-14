// Reading the detailed trace and daemon.log in the app (docs/SPEC.md, Detailed logging, #520),
// with the filters and run choice `pnpm logs` uses (trace-read.ts in @fd/shared). Only reads.
import { open, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type DaemonLogTail,
  matches,
  parseTraceLine,
  TRACE_FILE,
  type TraceFileLine,
  type TraceQuery,
  type TraceView,
  traceFiles,
  traceRuns,
} from '@fd/shared';

/** How many events one read gives at most. */
export const TRACE_PAGE = 200;
/** How much of the end of daemon.log one read gives. */
export const DAEMON_LOG_TAIL = 64 * 1024;

/**
 * A run's events that pass the filters, newest first, at most `limit`, from before `before` (a
 * sequence number) when given. It reads the run's parts from the newest and stops once it has
 * the page, so paging back reads no more than it needs.
 */
export async function readTrace(
  dir: string | null,
  query: TraceQuery,
  now = Date.now(),
): Promise<TraceView> {
  const names = dir ? await readdir(dir).catch(() => [] as string[]) : [];
  const files = names.filter((n) => TRACE_FILE.test(n));
  const runs = traceRuns(files);
  const run = query.run && runs.includes(query.run) ? query.run : (runs.at(-1) ?? null);
  if (!dir || !run) return { runs, run, lines: [], more: false };
  const limit = Math.min(query.limit ?? TRACE_PAGE, TRACE_PAGE);
  const lines: TraceFileLine[] = [];
  let more = false;
  // Newest part first, and within a part its newest lines first.
  for (const name of traceFiles(files, run).reverse()) {
    const text = await readFile(path.join(dir, name), 'utf8').catch(() => '');
    const rows = text.split('\n');
    for (let i = rows.length - 1; i >= 0; i--) {
      const line = parseTraceLine(rows[i] as string);
      if (!line || (query.before !== undefined && line.seq >= query.before)) continue;
      if (!matches(line, query, now)) continue;
      if (lines.length === limit) {
        more = true;
        break;
      }
      lines.push(line);
    }
    if (more) break;
  }
  return { runs, run, lines, more };
}

/** The end of daemon.log, from the start of a line, and whether the file goes on before it. */
export async function readDaemonLog(dir: string | null): Promise<DaemonLogTail> {
  if (!dir) return { text: '', cut: false };
  const file = path.join(dir, 'daemon.log');
  const handle = await open(file, 'r').catch(() => null);
  if (!handle) return { text: '', cut: false };
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - DAEMON_LOG_TAIL);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    let text = buffer.toString('utf8');
    // Cut part way into the file, its first line is only the rest of one.
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    return { text, cut: start > 0 };
  } finally {
    await handle.close();
  }
}
