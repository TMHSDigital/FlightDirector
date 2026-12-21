// The current branch's pull request for the git panel, read with the GitHub CLI (a fixed,
// read-only `gh pr view` query; docs/SPEC.md, Git panel).
import { type CheckState, PrInfo } from '@fd/shared';
import { z } from 'zod';
import { type GhResult, type RunGh, runGh } from './gh.js';

const FIELDS = 'number,title,url,state,isDraft,reviewDecision,statusCheckRollup';
const TTL_MS = 30_000;

// What gh prints for --json FIELDS. Check runs and legacy status contexts look different.
const GhCheck = z.looseObject({
  name: z.string().optional(),
  context: z.string().optional(),
  status: z.string().optional(),
  conclusion: z.string().optional(),
  state: z.string().optional(),
});
const GhPr = z.object({
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  reviewDecision: z.string().optional().nullable(),
  statusCheckRollup: z.array(GhCheck).optional().nullable(),
});

/** One check's state: from a check run's status and conclusion, or a status context's state. */
export function checkState(c: {
  status?: string;
  conclusion?: string;
  state?: string;
}): CheckState {
  if (c.status !== undefined) {
    if (c.status !== 'COMPLETED') return 'pending';
    if (c.conclusion === 'SUCCESS') return 'pass';
    if (c.conclusion === 'SKIPPED' || c.conclusion === 'NEUTRAL') return 'skipped';
    return 'fail';
  }
  if (c.state === 'SUCCESS') return 'pass';
  if (c.state === 'PENDING' || c.state === 'EXPECTED') return 'pending';
  return 'fail';
}

/** `gh pr view --json FIELDS` output as the panel's PR summary. */
export function parsePr(json: string): PrInfo {
  const pr = GhPr.parse(JSON.parse(json));
  return PrInfo.parse({
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state,
    isDraft: pr.isDraft,
    reviewDecision: pr.reviewDecision || null,
    checks: (pr.statusCheckRollup ?? []).map((c) => ({
      name: c.name ?? c.context ?? 'check',
      state: checkState(c),
    })),
  });
}

/**
 * What gh said of a branch: its pull request, or null when there is none, or why it could not
 * tell. `gh`: it is missing or not signed in; `limit`: GitHub's rate limit; `other`: offline, a
 * repo that is not on GitHub, and the rest.
 */
export type PrAnswer = { at: number } & PrRead;
export type PrRead = { pr: PrInfo | null } | { failed: 'gh' | 'limit' | 'other' };

/** Why `gh pr view` failed, from how it ended and what it printed. */
export function prFailure({ err, stderr }: Pick<GhResult, 'err' | 'stderr'>): PrRead {
  if (/no pull requests found/i.test(stderr)) return { pr: null };
  if (/rate limit/i.test(stderr)) return { failed: 'limit' };
  // gh exits 4 when it needs a sign-in.
  if (err?.code === 'ENOENT' || err?.code === 4 || /gh auth login/i.test(stderr)) {
    return { failed: 'gh' };
  }
  return { failed: 'other' };
}

/** The PR for the branch checked out in `root`. */
export async function readPr(root: string, run: RunGh = runGh): Promise<PrRead> {
  const { err, stdout, stderr } = await run(['pr', 'view', '--json', FIELDS], {
    cwd: root,
    timeout: 15_000,
  });
  if (err) return prFailure({ err, stderr });
  try {
    return { pr: parsePr(stdout) };
  } catch {
    return { failed: 'other' };
  }
}

/**
 * gh goes over the network, so results are reused for 30 seconds per repo and branch: another
 * branch checked out there is another pull request (#490).
 */
export class PrCache {
  readonly #read: (root: string) => Promise<PrRead>;
  readonly #now: () => number;
  readonly #entries = new Map<string, { at: number; value: Promise<PrAnswer> }>();

  constructor(read: (root: string) => Promise<PrRead> = readPr, now: () => number = Date.now) {
    this.#read = read;
    this.#now = now;
  }

  /** The answer, with when it was asked for. */
  get(root: string, branch = ''): Promise<PrAnswer> {
    const now = this.#now();
    // Old answers go, so the map holds only what is still reused.
    for (const [key, entry] of this.#entries) {
      if (now - entry.at >= TTL_MS) this.#entries.delete(key);
    }
    const key = `${root}\0${branch}`;
    const hit = this.#entries.get(key);
    if (hit) return hit.value;
    const value = this.#read(root).then((read) => ({ at: now, ...read }));
    this.#entries.set(key, { at: now, value });
    return value;
  }
}
