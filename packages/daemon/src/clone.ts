// Cloning a repository into a new folder (docs/SPEC.md, Launches; #102). The daemon's one git
// write that reaches the network, kept to the same limits as its others: a fixed argument array
// with the URL after `--`, only the https and ssh transports (GIT_ALLOW_PROTOCOL, which covers
// submodules and redirects too), no submodules, no terminal prompts, and the hooks of no repo run.
// Credentials stay with git's own credential helper or ssh agent: the daemon never sees one.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  CloneRequest,
  type CloneStatus,
  errorText,
  type GitHubRepo,
  type GitHubRepoList,
  MAX_GITHUB_REPOS,
} from '@fd/shared';
import { RequestError } from './errors.js';
import { type RunGh, runGh } from './gh.js';
import { gitEnv, NO_REPO_HOOKS } from './git.js';

/** The last progress step git printed ("Receiving objects:  45% (12/27)"), or nulls. */
export function cloneProgress(stderr: string): { phase: string | null; percent: number | null } {
  // git redraws a step with \r, and moves on with \n: the last match is the latest.
  const lines = stderr.split(/[\r\n]+/).reverse();
  for (const line of lines) {
    const m = /^(?:remote: )?([A-Za-z][A-Za-z ]+?):\s+(\d{1,3})%/.exec(line.trim());
    if (m?.[1] && m[2]) return { phase: m[1], percent: Math.min(100, Number(m[2])) };
  }
  return {
    phase: lines.some((l) => l.startsWith('Cloning into')) ? 'Connecting' : null,
    percent: null,
  };
}

/** Why a clone failed, in plain words, from what git printed. */
export function cloneError(stderr: string): string {
  if (/repository .* not found|not found|does not exist/i.test(stderr)) {
    return 'The repository was not found, or you do not have access to it. Check the URL, and that you are signed in to the host.';
  }
  if (/authentication failed|could not read username|permission denied \(publickey/i.test(stderr)) {
    return 'Git could not sign in to the host. Sign in through Git Credential Manager or gh auth login, or check your SSH key, then try again.';
  }
  if (
    /could not resolve host|unable to access|connection timed out|network is unreachable/i.test(
      stderr,
    )
  ) {
    return 'Could not reach the host. Check the URL and your connection.';
  }
  if (/already exists and is not an empty directory/i.test(stderr)) {
    return 'That folder already exists. Choose another name.';
  }
  const lines = stderr
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l && !/^(Cloning into|remote:|Receiving|Resolving|Updating|Counting|Compressing)/.test(l),
    );
  const last = lines.at(-1) ?? 'git exited with an error.';
  return last.replace(/^(fatal|error): /i, '').slice(0, 500);
}

/** Starts git as a clone does; replaced in tests. */
export type SpawnClone = (args: readonly string[], cwd: string) => ChildProcess;

/**
 * The environment every clone's git runs with (#342): only the https and ssh transports, no
 * terminal prompts, and the hooks of no repo. The URL check in CloneService is the first layer;
 * this is the second, and it also covers submodules and redirects.
 */
export function cloneEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...gitEnv(base),
    ...NO_REPO_HOOKS,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'https:ssh',
    LC_ALL: 'C',
  };
}

export const spawnClone: SpawnClone = (args, cwd) =>
  spawn('git', [...args], {
    cwd,
    windowsHide: true,
    env: cloneEnv(),
  });

interface Job {
  status: CloneStatus;
  child: ChildProcess | null;
  stderr: string;
}

/** How many finished clones are remembered, for a page that asks after it finished. */
const KEEP = 20;

/**
 * Clones in progress and just finished. A clone goes only into a folder that does not exist yet,
 * so a clone that fails or is cancelled removes that folder: it is the clone's own, never the
 * user's. A finished clone is added to Recent.
 */
export class CloneService {
  readonly #jobs = new Map<string, Job>();
  readonly #spawn: SpawnClone;
  readonly #onDone: (folder: string) => Promise<void>;

  constructor(onDone: (folder: string) => Promise<void>, start: SpawnClone = spawnClone) {
    this.#onDone = onDone;
    this.#spawn = start;
  }

  /** Start a clone; throws RequestError for a bad request, a missing parent, or a taken name. */
  async start(input: unknown): Promise<CloneStatus> {
    const parsed = CloneRequest.safeParse(input);
    if (!parsed.success) throw new RequestError(parsed.error.issues[0]?.message ?? 'bad clone');
    const { url, parent, folder } = parsed.data;
    const parentStat = await stat(parent).catch(() => null);
    if (!parentStat?.isDirectory()) throw new RequestError(`The folder ${parent} does not exist.`);
    const target = path.join(parent, folder);
    // Made here, not by git, and not recursively: a folder that exists (another clone's, still
    // running, or the user's) fails with EEXIST, so the folder removed on failure is always this
    // clone's own. git clones into an empty folder.
    try {
      await mkdir(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new RequestError(`${target} already exists. Choose another name.`);
      }
      throw new RequestError(`Could not make ${target}: ${errorText(err)}`);
    }
    const id = randomUUID();
    const job: Job = {
      status: { id, state: 'cloning', phase: null, percent: null, path: target, error: null },
      child: null,
      stderr: '',
    };
    this.#jobs.set(id, job);
    this.#trim();
    let child: ChildProcess;
    try {
      child = this.#spawn(
        ['clone', '--progress', '--no-recurse-submodules', '--', url, target],
        parent,
      );
    } catch (err) {
      // git could not even be asked (#495): nothing of this clone is left behind.
      this.#jobs.delete(id);
      await removeOwnFolder(target);
      throw new RequestError(`Could not start git: ${errorText(err)}`);
    }
    job.child = child;
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      job.stderr = (job.stderr + chunk).slice(-16_000);
      job.status = { ...job.status, ...cloneProgress(job.stderr) };
    });
    // Once only: a git that cannot start emits 'error' and then 'close' (#495).
    let finished = false;
    const finish = async (code: number | null, err?: Error) => {
      if (finished) return;
      finished = true;
      job.child = null;
      if (job.status.state !== 'cloning') return;
      if (code === 0 && !err) {
        job.status = { ...job.status, state: 'done', phase: 'Done', percent: 100 };
        await this.#onDone(target).catch((e: unknown) =>
          console.error(`daemon: could not add the clone ${target} to Recent:`, e),
        );
        return;
      }
      // The folder goes before the failure is told, so the page never sees it left behind.
      const error = err ? `Could not start git: ${err.message}` : cloneError(job.stderr);
      // In daemon.log too, past the 20 jobs kept (#618), with any sign-in a URL carried taken out.
      console.warn(
        `daemon: the clone into ${target} failed: ${error.replace(/\/\/[^/@\s]+@/g, '//')}`,
      );
      await removeOwnFolder(target);
      if (job.status.state === 'cloning') job.status = { ...job.status, state: 'failed', error };
    };
    child.once('error', (err) => void finish(null, err));
    child.once('close', (code) => void finish(code));
    return job.status;
  }

  status(id: string): CloneStatus | null {
    return this.#jobs.get(id)?.status ?? null;
  }

  /** Stop a clone that is running and remove its folder; a finished one is left as it is. */
  async cancel(id: string, waitMs = 5000): Promise<CloneStatus | null> {
    const job = this.#jobs.get(id);
    if (!job) return null;
    if (job.status.state !== 'cloning') return job.status;
    job.status = { ...job.status, state: 'cancelled', phase: null, percent: null };
    const child = job.child;
    if (child) {
      const closed = new Promise((resolve) => child.once('close', resolve));
      child.kill();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise((resolve) => {
        timer = setTimeout(resolve, waitMs);
      });
      await Promise.race([closed, late]);
      clearTimeout(timer);
    }
    await removeOwnFolder(job.status.path);
    return job.status;
  }

  /** Whether a clone is running now: Quit then waits longer, to remove its folder (#617). */
  running(): boolean {
    return [...this.#jobs.values()].some((j) => j.status.state === 'cloning');
  }

  /** For Quit: every clone still running is stopped and its folder removed, as Cancel does. */
  async dispose(waitMs = 1000): Promise<void> {
    const running = [...this.#jobs.values()].filter((j) => j.status.state === 'cloning');
    await Promise.all(running.map((j) => this.cancel(j.status.id, waitMs)));
  }

  #trim(): void {
    const done = [...this.#jobs.entries()].filter(([, j]) => j.status.state !== 'cloning');
    for (const [id] of done.slice(0, Math.max(0, done.length - KEEP))) this.#jobs.delete(id);
  }
}

/**
 * Remove a clone's folder, which did not exist before it started; a failure is only logged. On
 * Windows, stopping git ends git.exe but not the helpers it started (git-remote-https, ssh,
 * index-pack), which hold the folder open a moment longer (#493): a busy folder is tried again
 * with a growing wait, 100 ms more each time, for about 9 seconds in all.
 */
export async function removeOwnFolder(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true, maxRetries: 13, retryDelay: 100 }).catch(
    (err: unknown) => console.error('daemon: could not remove a cancelled clone:', err),
  );
}

/** The user's repositories from gh's own API answer, newest push first, at most a page. */
export function parseGitHubRepos(json: string): GitHubRepo[] {
  const rows = JSON.parse(json) as unknown;
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, MAX_GITHUB_REPOS).flatMap((r) => {
    const row = r as Record<string, unknown>;
    return typeof row.full_name === 'string' &&
      typeof row.clone_url === 'string' &&
      typeof row.ssh_url === 'string'
      ? [
          {
            name: row.full_name,
            url: row.clone_url,
            sshUrl: row.ssh_url,
            private: row.private === true,
            description:
              typeof row.description === 'string' ? row.description.slice(0, 1000) : null,
          },
        ]
      : [];
  });
}

/**
 * The repositories the user can reach on GitHub (their own, their organizations', and those they
 * collaborate on), most recently pushed first, through one fixed read-only `gh api` call.
 */
export async function readGitHubRepos(run: RunGh = runGh): Promise<GitHubRepoList> {
  const { err, stdout, stderr } = await run(
    [
      'api',
      `user/repos?per_page=${MAX_GITHUB_REPOS}&sort=pushed&affiliation=owner,collaborator,organization_member`,
    ],
    { timeout: 20_000, maxBuffer: 8 * 1024 * 1024 },
  );
  if (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    return {
      repos: [],
      error: missing
        ? 'The GitHub CLI (gh) was not found. Paste a URL instead.'
        : /auth login|not logged in/i.test(stderr)
          ? 'The GitHub CLI is not signed in (gh auth login). Paste a URL instead.'
          : 'Could not list your GitHub repositories. Paste a URL instead.',
    };
  }
  try {
    return { repos: parseGitHubRepos(stdout), error: null };
  } catch {
    return { repos: [], error: 'Could not read the list of your GitHub repositories.' };
  }
}
