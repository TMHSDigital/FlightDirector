// Every gh the daemon runs (#425): fixed read-only queries as argument arrays, never a shell,
// with the flights' environment (so no hook token the daemon inherited reaches it, #357), and
// never a prompt. The result is resolved, never rejected: a missing gh, a signed-out one, or no
// network is an answer the callers turn into "none".
import { flightEnv } from './flight-env.js';
import { type ProgramResult, runProgram } from './program-thread.js';
import { trace } from './trace.js';

export type GhResult = ProgramResult;

export type RunGh = (
  args: readonly string[],
  options: { cwd?: string; timeout: number; maxBuffer?: number },
) => Promise<GhResult>;

export const runGh: RunGh = async (args, options) => {
  const started = performance.now();
  const result = await runProgram('gh', args, {
    ...options,
    env: { ...flightEnv(process.env), GH_PROMPT_DISABLED: '1' },
  });
  // In the detailed trace as git's runs are (#590): its arguments, how it ended, never its output.
  if (trace.on('debug')) {
    const { err } = result;
    trace.emit('debug', 'daemon', 'gh', args[0] ?? 'gh', {}, () => ({
      ...(options.cwd ? { cwd: options.cwd } : {}),
      argv: [...args],
      exit: err ? (err.code ?? err.signal ?? 'failed') : 0,
      ms: Math.round(performance.now() - started),
    }));
  }
  return result;
};
