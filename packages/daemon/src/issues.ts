// A repo's GitHub issues, read with the GitHub CLI: the open ones for a launch row's Issue picker
// (#332) and the Assistant's list_issues, and one issue for its issue_detail. Fixed, read-only
// `gh issue list` and `gh issue view` queries, as argument arrays (docs/SPEC.md, Launches, and
// Assistant).
import { type IssueList, MAX_ISSUES } from '@fd/shared';
import { type RunGh, runGh } from './gh.js';

export type Issue = IssueList['issues'][number];

/** The most issues one read returns (the Assistant may ask for this many; the picker takes 50). */
export const MAX_ISSUE_ROWS = 100;
/** How much of an issue's body issue_detail gives. */
export const ISSUE_BODY_CHARS = 4000;

/** What issue_detail tells the Assistant about one issue. */
export interface IssueDetail {
  number: number;
  title: string;
  state: string;
  labels: string[];
  assignees: string[];
  body: string;
}

/** What to ask `gh issue list` for: only issues with this label, and how many. */
export interface IssueQuery {
  label?: string | undefined;
  limit?: number | undefined;
}

const names = (list: unknown, key: string): string[] =>
  Array.isArray(list)
    ? list.flatMap((item) => {
        const value = (item as Record<string, unknown> | null)?.[key];
        return typeof value === 'string' ? [value.slice(0, 100)] : [];
      })
    : [];

/** `gh issue list --json number,title[,labels]` output as a list; rows that do not fit are left out. */
export function parseIssues(json: string, limit: number = MAX_ISSUES): Issue[] {
  const rows = JSON.parse(json) as unknown;
  if (!Array.isArray(rows)) return [];
  return rows
    .flatMap((r) => {
      const row = r as Record<string, unknown>;
      if (!Number.isInteger(row.number) || (row.number as number) <= 0) return [];
      if (typeof row.title !== 'string') return [];
      return [
        {
          number: row.number as number,
          title: row.title.slice(0, 1000),
          ...(Array.isArray(row.labels) ? { labels: names(row.labels, 'name').slice(0, 30) } : {}),
        },
      ];
    })
    .slice(0, limit);
}

/** `gh issue view --json number,title,state,labels,assignees,body` output, or null. */
export function parseIssueDetail(json: string): IssueDetail | null {
  const row = JSON.parse(json) as Record<string, unknown> | null;
  if (!row || !Number.isInteger(row.number) || typeof row.title !== 'string') return null;
  return {
    number: row.number as number,
    title: row.title.slice(0, 1000),
    state: typeof row.state === 'string' ? row.state.slice(0, 20) : 'UNKNOWN',
    labels: names(row.labels, 'name').slice(0, 30),
    assignees: names(row.assignees, 'login').slice(0, 30),
    body: typeof row.body === 'string' ? row.body.slice(0, ISSUE_BODY_CHARS) : '',
  };
}

async function gh(run: RunGh, root: string, args: string[]): Promise<string | null> {
  const { err, stdout } = await run(args, { cwd: root, timeout: 15_000 });
  return err ? null : stdout;
}

/** gh could not be asked: missing, signed out, offline, or the repo is not on GitHub (#590). */
export class IssuesUnreadable extends Error {}

/**
 * The open issues of the repo at `root`, newest first. With a query (the Assistant's), each
 * carries its labels, and a gh that could not be asked rejects with IssuesUnreadable, so it is
 * never read as "no open issues" (#590); without one (the Launch row's picker), it is none. A label
 * goes as `--label=<label>`, so it is never read as another option.
 */
export async function readIssues(
  root: string,
  query?: IssueQuery,
  run: RunGh = runGh,
): Promise<Issue[]> {
  const limit = Math.min(query?.limit ?? MAX_ISSUES, MAX_ISSUE_ROWS);
  const out = await gh(run, root, [
    'issue',
    'list',
    '--state',
    'open',
    '--json',
    query ? 'number,title,labels' : 'number,title',
    '--limit',
    String(limit),
    ...(query?.label ? [`--label=${query.label}`] : []),
  ]);
  const unreadable = () =>
    new IssuesUnreadable(
      'gh could not list the issues: it may be missing or signed out (gh auth login), the network may be down, or the repo is not on GitHub',
    );
  if (out === null) {
    if (query) throw unreadable();
    return [];
  }
  try {
    return parseIssues(out, limit);
  } catch {
    if (query) throw unreadable();
    return [];
  }
}

/** One issue of the repo at `root`, or null when gh cannot read it. */
export async function readIssueDetail(
  root: string,
  issue: number,
  run: RunGh = runGh,
): Promise<IssueDetail | null> {
  const out = await gh(run, root, [
    'issue',
    'view',
    String(issue),
    '--json',
    'number,title,state,labels,assignees,body',
  ]);
  if (out === null) return null;
  try {
    return parseIssueDetail(out);
  } catch {
    return null;
  }
}
