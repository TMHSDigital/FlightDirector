import {
  type ChangeKind,
  type DiffSpec,
  errorText,
  type FileChange,
  type GitSummary,
  type PrInfo,
} from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import { useLiveTick } from './liveTick';
import { Resizable } from './SectionResize';
import { useBoard } from './store';
import { relativeTime } from './time';

/** Daemon calls the git panel and diff tiles use, bound to the connection by the app. */
export interface GitApi {
  summary(flightId: string): Promise<GitSummary | null>;
  diff(flightId: string, spec: DiffSpec): Promise<import('@fd/shared').DiffResponse>;
  commitFiles(flightId: string, sha: string): Promise<FileChange[]>;
  pr(flightId: string): Promise<PrInfo | null>;
  /**
   * Files view: one folder of the flight's root, and one file's text. With `known`, the hash the
   * editor holds, an unchanged file answers { unchanged: true } instead of its text.
   */
  listDir(flightId: string, path: string): Promise<import('@fd/shared').DirListing>;
  /** Every file under the flight's root, for "Go to file". */
  fileNames(flightId: string): Promise<import('@fd/shared').FileNames>;
  /** Text in the flight's files (#347), as one fixed string. */
  findInFiles(
    flightId: string,
    query: string,
    matchCase: boolean,
  ): Promise<import('@fd/shared').FileHits>;
  readFile(flightId: string, path: string, known?: string): Promise<import('@fd/shared').FileRead>;
  /** A picture under the flight's root, as its bytes (#644). */
  readImage(flightId: string, path: string): Promise<Blob>;
  /** Save an edited file; refused with { conflict: true } if it changed since `baseHash`. */
  saveFile(
    flightId: string,
    path: string,
    text: string,
    baseHash: string,
  ): Promise<import('@fd/shared').SaveFileResponse>;
}

export const KIND_LETTER: Record<ChangeKind, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  typechange: 'T',
  untracked: 'U',
  conflicted: '!',
};

export type OpenDiff = (flightId: string, spec: DiffSpec, title: string) => void;

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; summary: GitSummary | null }
  | { kind: 'error'; message: string };

/** The read-only git panel for one flight (docs/SPEC.md, Git panel). */
export function GitPanel({
  flightId,
  git,
  onOpenDiff,
  onReview,
}: {
  flightId: string | null;
  git: GitApi;
  onOpenDiff: OpenDiff;
  /** Every diff of the working tree changes or the branch changes in one tab (#262). */
  onReview?: (flightId: string, which: 'changes' | 'branch') => void;
}) {
  const tick = useLiveTick(flightId);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  // Another flight: its repo is read afresh, so nothing of the last one is shown, or clicked
  // with this flight's id, meanwhile (#479). A live refresh of the same flight keeps its view.
  const [shownFor, setShownFor] = useState(flightId);
  if (shownFor !== flightId) {
    setShownFor(flightId);
    setLoad({ kind: 'loading' });
  }
  const removed = useBoard((s) => s.flights.find((f) => f.id === flightId)?.worktreeRemoved);

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick only triggers a refetch when the daemon says the repo changed
  useEffect(() => {
    if (!flightId) return;
    let cancelled = false;
    git.summary(flightId).then(
      (summary) => !cancelled && setLoad({ kind: 'ready', summary }),
      (err: unknown) => !cancelled && setLoad({ kind: 'error', message: errorText(err) }),
    );
    return () => {
      cancelled = true;
    };
  }, [flightId, git, tick]);

  if (!flightId) return <p className="git-note">Focus a flight to see its repository.</p>;
  if (load.kind === 'loading') return <p className="git-note">Reading the repository...</p>;
  if (load.kind === 'error') return <p className="git-note error">{load.message}</p>;
  if (!load.summary) {
    return (
      <p className="git-note">
        {removed
          ? "This flight's worktree was removed."
          : 'This folder is not in a git repository.'}
      </p>
    );
  }

  const { status, base, commits, ahead, mergeBase, branchFiles, totals } = load.summary;
  const open = (spec: DiffSpec, file: FileChange, label: string) =>
    onOpenDiff(flightId, spec, `${fileName(file.path)} (${label})`);

  return (
    <div className="git-sections">
      <details open>
        <summary title="The branch this flight's folder is on, and how far it is ahead of or behind its upstream">
          Branch
        </summary>
        <div className="git-branch">
          <div className="git-branch-name">{status.branch ?? 'detached HEAD'}</div>
          <div className="git-meta">
            {status.upstream
              ? `${status.upstream} · ${status.ahead} ahead, ${status.behind} behind`
              : 'no upstream'}
          </div>
        </div>
      </details>

      <details open>
        <summary title="Uncommitted changes, staged and not. Click a file for its diff.">
          Changes <span className="count">{totals.staged + totals.unstaged}</span>
        </summary>
        <Resizable section="gitChanges" label="Height of Changes">
          {status.staged.length === 0 && status.unstaged.length === 0 && (
            <p className="git-note">No changes.</p>
          )}
          {onReview && status.staged.length + status.unstaged.length > 0 && (
            <button
              type="button"
              className="link-button review-all"
              title="Every changed file's diff in one tab, to read top to bottom"
              onClick={() => onReview(flightId, 'changes')}
            >
              Review all
            </button>
          )}
          {status.staged.length > 0 && (
            <FileList
              title="Staged"
              files={status.staged}
              total={totals.staged}
              onOpen={(f) =>
                open({ kind: 'staged', path: f.path, origPath: f.origPath }, f, 'staged')
              }
            />
          )}
          {status.unstaged.length > 0 && (
            <FileList
              title="Not staged"
              files={status.unstaged}
              total={totals.unstaged}
              onOpen={(f) => open({ kind: 'unstaged', path: f.path }, f, 'working tree')}
            />
          )}
        </Resizable>
      </details>

      <PrSection flightId={flightId} git={git} branch={status.branch} />

      {mergeBase && base && branchFiles.length > 0 && (
        <details open>
          <summary title="Every file this branch changed since it left its base, committed changes only">
            Branch changes <span className="count">{totals.branchFiles}</span>
          </summary>
          {onReview && (
            <button
              type="button"
              className="link-button review-all"
              title="Every file the branch changed, each diff in one tab, to read top to bottom"
              onClick={() => onReview(flightId, 'branch')}
            >
              Review all
            </button>
          )}
          <FileList
            title={`Since ${base}`}
            files={branchFiles}
            total={totals.branchFiles}
            onOpen={(f) =>
              open(
                { kind: 'branch', base: mergeBase, path: f.path, origPath: f.origPath },
                f,
                'branch',
              )
            }
          />
        </details>
      )}

      <details open>
        <summary title="Recent commits on this branch. Click one for the files it changed.">
          Commits{' '}
          <span className="count">
            {ahead && base ? `${commits.length} not on ${base}` : 'recent'}
          </span>
        </summary>
        <Resizable section="gitCommits" label="Height of Commits">
          {commits.length === 0 && <p className="git-note">No commits yet.</p>}
          <ul className="git-commits">
            {commits.map((c) => (
              <CommitRow
                key={c.sha}
                flightId={flightId}
                git={git}
                commit={c}
                onOpenDiff={onOpenDiff}
              />
            ))}
          </ul>
        </Resizable>
      </details>
    </div>
  );
}

const REVIEW: Record<string, string> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes requested',
  REVIEW_REQUIRED: 'review required',
};

/** The branch's pull request with its checks; hidden when there is none or gh is unavailable. */
function PrSection({
  flightId,
  git,
  branch,
}: {
  flightId: string;
  git: GitApi;
  branch: string | null;
}) {
  const tick = useLiveTick(flightId);
  const [pr, setPr] = useState<PrInfo | null>(null);
  // Another flight's pull request is never shown under this one while gh answers (#479).
  const [prFor, setPrFor] = useState(flightId);
  if (prFor !== flightId) {
    setPrFor(flightId);
    setPr(null);
  }

  // What its row says of it (#643): when that changes, this is out of date.
  const onRow = useBoard((s) => JSON.stringify(s.flights.find((f) => f.id === flightId)?.pr));

  // biome-ignore lint/correctness/useExhaustiveDependencies: branch, tick, and onRow only trigger a refetch (the daemon caches gh for 30 seconds)
  useEffect(() => {
    let cancelled = false;
    git.pr(flightId).then(
      (p) => !cancelled && setPr(p),
      () => !cancelled && setPr(null),
    );
    return () => {
      cancelled = true;
    };
  }, [flightId, git, branch, tick, onRow]);

  // Its row's chip was clicked: open at it, once.
  const asked = useBoard((s) => s.prShown === flightId);
  const section = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!asked || !pr || !section.current) return;
    section.current.open = true;
    section.current.scrollIntoView?.({ block: 'nearest' });
    useBoard.setState({ prShown: null });
  }, [asked, pr]);

  if (!pr) return null;
  const counts = { pass: 0, fail: 0, pending: 0, skipped: 0 };
  for (const c of pr.checks) counts[c.state]++;
  const state = pr.isDraft && pr.state === 'OPEN' ? 'draft' : pr.state.toLowerCase();

  return (
    <details open ref={section}>
      <summary title="The open pull request for this branch, from GitHub">
        Pull request <span className="count">#{pr.number}</span>
      </summary>
      <div className="git-pr">
        <button
          type="button"
          className="git-pr-title"
          onClick={() => window.fd.openExternal(pr.url)}
          title={pr.url}
        >
          {pr.title}
        </button>
        <div className="git-meta">
          <span className={`pr-state pr-${state}`}>{state}</span>
          {pr.reviewDecision &&
            ` · ${REVIEW[pr.reviewDecision] ?? pr.reviewDecision.toLowerCase()}`}
        </div>
        {pr.checks.length > 0 && (
          <div className="git-meta pr-checks">
            {counts.fail > 0 && <span className="check-fail">{counts.fail} failing</span>}
            {counts.pending > 0 && <span className="check-pending">{counts.pending} pending</span>}
            {counts.pass > 0 && <span className="check-pass">{counts.pass} passing</span>}
            {counts.skipped > 0 && <span>{counts.skipped} skipped</span>}
          </div>
        )}
        {counts.fail > 0 && (
          <ul className="git-checks">
            {pr.checks
              .filter((c) => c.state === 'fail')
              .map((c) => (
                <li key={c.name} className="check-fail">
                  {c.name}
                </li>
              ))}
          </ul>
        )}
      </div>
    </details>
  );
}

function FileList({
  title,
  files,
  total,
  onOpen,
}: {
  title: string;
  files: FileChange[];
  /** How many files changed; the daemon lists only the first few hundred. */
  total: number;
  onOpen: (file: FileChange) => void;
}) {
  return (
    <>
      <div className="git-subhead">
        {title} <span className="count">{total}</span>
      </div>
      <ul className="git-files">
        {files.map((f) => (
          <li key={`${f.kind}:${f.path}`}>
            <button
              type="button"
              onClick={() => onOpen(f)}
              title={f.origPath ? `${f.origPath} -> ${f.path}` : f.path}
            >
              <span className={`kind kind-${f.kind}`}>{KIND_LETTER[f.kind]}</span>
              <span className="file">{fileName(f.path)}</span>
              <span className="dir">{dirName(f.path)}</span>
            </button>
          </li>
        ))}
      </ul>
      {total > files.length && <p className="git-note">{total - files.length} more not listed.</p>}
    </>
  );
}

function CommitRow({
  flightId,
  git,
  commit,
  onOpenDiff,
}: {
  flightId: string;
  git: GitApi;
  commit: GitSummary['commits'][number];
  onOpenDiff: OpenDiff;
}) {
  const [files, setFiles] = useState<FileChange[] | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFiles = async () => {
    setError(null);
    try {
      setFiles(await git.commitFiles(flightId, commit.sha));
    } catch (err) {
      setError(errorText(err));
    }
  };
  // A list that failed to load is asked for again the next time the row opens.
  const toggle = () => {
    setOpen(!open);
    if (!open && !files) void loadFiles();
  };

  return (
    <li>
      <button
        type="button"
        className="git-commit"
        title={open ? 'Hide the files this commit changed' : 'Show the files this commit changed'}
        onClick={toggle}
        aria-expanded={open}
      >
        <span className="subject">{commit.subject}</span>
        <span className="git-meta">
          {commit.short} · {commit.author} · {relativeTime(commit.time)}
        </span>
      </button>
      {open && error && (
        <p className="git-note error">
          Could not list this commit's files: {error}{' '}
          <button
            type="button"
            className="link-button"
            title="List this commit's files again"
            onClick={() => void loadFiles()}
          >
            Try again
          </button>
        </p>
      )}
      {open && files && (
        <ul className="git-files nested">
          {files.map((f) => (
            <li key={f.path}>
              <button
                type="button"
                onClick={() =>
                  onOpenDiff(
                    flightId,
                    { kind: 'commit', sha: commit.sha, path: f.path, origPath: f.origPath },
                    `${fileName(f.path)} (${commit.short})`,
                  )
                }
                title={f.path}
              >
                <span className={`kind kind-${f.kind}`}>{KIND_LETTER[f.kind]}</span>
                <span className="file">{fileName(f.path)}</span>
                <span className="dir">{dirName(f.path)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function fileName(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

function dirName(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}
