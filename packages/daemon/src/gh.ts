// Every gh the daemon runs (#425): fixed read-only queries as argument arrays, never a shell,
// with the flights' environment (so no hook token the daemon inherited reaches it, #357), and
// never a prompt. The result is resolved, never rejected: a missing gh, a signed-out one, or no
// network is an answer the callers turn into "none".
import { type ExecFileException, execFile } from 'node:child_process';
import { flightEnv } from './flight-env.js';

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
      (err, stdout, stderr) => resolve({ err, stdout: String(stdout), stderr: String(stderr) }),
    );
  });
