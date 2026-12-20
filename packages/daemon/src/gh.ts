// Every gh the daemon runs (#425): fixed read-only queries as argument arrays, never a shell,
// with the flights' environment (so no hook token the daemon inherited reaches it, #357), and
// never a prompt. The result is resolved, never rejected: a missing gh, a signed-out one, or no
// network is an answer the callers turn into "none".
import { type ExecFileException, execFile } from 'node:child_process';
import { flightEnv } from './flight-env.js';
import { loopTime } from './stall-watch.js';
import { trace } from './trace.js';

export interface GhResult {
  err: ExecFileException | null;
  stdout: string;
  stderr: string;
}

export type RunGh = (
  args: readonly string[],
  options: { cwd?: string; timeout: number; maxBuffer?: number },
) => Promise<GhResult>;

export const runGh: RunGh = (args, options) =>
  new Promise((resolve) => {
    const started = performance.now();
    // Starting a process is synchronous: timed for a stall line (#568).
    loopTime.time('start gh', () =>
      execFile(
        'gh',
        [...args],
        {
          ...(options.cwd ? { cwd: options.cwd } : {}),
          encoding: 'utf8',
          timeout: options.timeout,
          ...(options.maxBuffer ? { maxBuffer: options.maxBuffer } : {}),
          windowsHide: true,
          env: { ...flightEnv(process.env), GH_PROMPT_DISABLED: '1' },
        },
        (err, stdout, stderr) => {
          // In the detailed trace as git's runs are (#590): its arguments, how it ended, never its
          // output.
          if (trace.on('debug')) {
            trace.emit('debug', 'daemon', 'gh', args[0] ?? 'gh', {}, () => ({
              ...(options.cwd ? { cwd: options.cwd } : {}),
              argv: [...args],
              exit: err ? (err.code ?? err.signal ?? 'failed') : 0,
              ms: Math.round(performance.now() - started),
            }));
          }
          resolve({ err, stdout: String(stdout), stderr: String(stderr) });
        },
      ),
    );
  });
