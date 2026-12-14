// The current branch's pull request for the git panel, read with the GitHub CLI (a fixed,
// read-only `gh pr view` query; docs/SPEC.md, Git panel).
import { type CheckState, PrInfo } from '@fd/shared';
import { z } from 'zod';
import { type RunGh, runGh } from './gh.js';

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

/** The PR for the branch checked out in `root`, or null (no PR, no gh, not signed in, offline). */
export async function readPr(root: string, run: RunGh = runGh): Promise<PrInfo | null> {
  const { err, stdout } = await run(['pr', 'view', '--json', FIELDS], {
    cwd: root,
    timeout: 15_000,
  });
  if (err) return null;
  try {
    return parsePr(stdout);
  } catch {
    return null;
  }
}

/**
 * gh goes over the network, so results are reused for 30 seconds per repo and branch: another
 * branch checked out there is another pull request (#490).
 */
export class PrCache {
  readonly #read: (root: string) => Promise<PrInfo | null>;
  readonly #now: () => number;
  readonly #entries = new Map<string, { at: number; value: Promise<PrInfo | null> }>();

  constructor(
    read: (root: string) => Promise<PrInfo | null> = readPr,
    now: () => number = Date.now,
  ) {
    this.#read = read;
    this.#now = now;
  }

  get(root: string, branch = ''): Promise<PrInfo | null> {
    const now = this.#now();
    // Old answers go, so the map holds only what is still reused.
    for (const [key, entry] of this.#entries) {
      if (now - entry.at >= TTL_MS) this.#entries.delete(key);
    }
    const key = `${root}\0${branch}`;
    const hit = this.#entries.get(key);
    if (hit) return hit.value;
    const value = this.#read(root);
    this.#entries.set(key, { at: now, value });
    return value;
  }
}
