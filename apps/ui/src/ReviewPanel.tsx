import { type DiffSpec, errorText, type GitSummary, promptable } from '@fd/shared';
import { useContext, useEffect, useRef, useState } from 'react';
import { PromptContext } from './boardContext';
import DiffPanel from './DiffPanel';
import { type GitApi, KIND_LETTER } from './GitPanel';
import { useLiveTick } from './liveTick';
import {
  commentPlace,
  type ReviewComment,
  type ReviewParams,
  reviewItems,
  reviewPrompt,
} from './review';
import { useBoard } from './store';

export type { ReviewParams } from './review';

/** How many files open with their diffs showing; the rest open on a click, to keep it light. */
const OPEN_AT_FIRST = 3;
/** How many more files Open all opens at a time: each open file holds a diff editor (#295). */
export const OPEN_ALL_STEP = 20;

/**
 * One open file's diff, which reads again only while it is on screen (or close to it): with many
 * files open, a repo change would otherwise read every one of them again.
 */
function ReviewDiff({
  git,
  flightId,
  spec,
  visible,
  refreshKey,
  comments,
  onComment,
  onRemove,
}: {
  git: GitApi;
  flightId: string;
  spec: DiffSpec;
  visible: boolean;
  refreshKey?: string;
  /** This file's comments, and adding or removing one (#301). */
  comments: readonly ReviewComment[];
  onComment: (comment: ReviewComment) => void;
  onRemove: (comment: ReviewComment) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(true);
  // The changed side's selected lines, and the comment being written on them.
  const [lines, setLines] = useState<{ start: number; end: number; text: string } | null>(null);
  const [draft, setDraft] = useState('');
  const add = () => {
    if (!lines || !draft.trim()) return;
    onComment({
      path: spec.path,
      start: lines.start,
      end: lines.end,
      quote: lines.text,
      text: draft,
    });
    setDraft('');
  };
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver((seen) => setNear(seen.some((e) => e.isIntersecting)), {
      rootMargin: '300px 0px',
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <>
      <div className="review-diff" ref={box}>
        <DiffPanel
          git={git}
          params={{ flightId, spec }}
          visible={visible && near}
          onSelect={setLines}
          showViewBar={false}
          {...(refreshKey !== undefined ? { refreshKey } : {})}
        />
      </div>
      {comments.length > 0 && (
        <ul className="review-comments">
          {comments.map((c) => (
            <li key={`${c.start}-${c.end}-${c.text}`}>
              <span className="muted">{commentPlace(c)}</span> {c.text}
              <button type="button" className="link-button" onClick={() => onRemove(c)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="review-comment-row">
        <input
          value={draft}
          aria-label={`Comment on ${spec.path}`}
          placeholder={
            lines
              ? `Comment on line${lines.end > lines.start ? `s ${lines.start}-${lines.end}` : ` ${lines.start}`}`
              : 'Select lines in the changed side to comment on them'
          }
          disabled={!lines}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') add();
          }}
        />
        <button type="button" disabled={!lines || !draft.trim()} onClick={add}>
          Add comment
        </button>
      </div>
    </>
  );
}

/**
 * Every diff of a flight's working tree changes or branch changes in one read-only tab (#262),
 * like a pull request's files: an index to jump from, then each file, which opens to its diff.
 * Only open files hold a diff editor. It follows the repo as it changes, like the Git view.
 */
export default function ReviewPanel({
  git,
  params,
  visible,
}: {
  git: GitApi;
  params: ReviewParams;
  visible: boolean;
}) {
  const tick = useLiveTick(params.flightId);
  const prompt = useContext(PromptContext);
  const canSend = useBoard((s) => {
    const f = s.flights.find((x) => x.id === params.flightId);
    return f !== undefined && promptable(f);
  });
  // Review comments, in this tab only until sent (#301).
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [sendNote, setSendNote] = useState<string | null>(null);
  const [summary, setSummary] = useState<GitSummary | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string> | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick only says the repo changed
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    git.summary(params.flightId).then(
      (s) => {
        if (cancelled) return;
        setSummary(s);
        setError(null);
      },
      (err: unknown) => !cancelled && setError(errorText(err)),
    );
    return () => {
      cancelled = true;
    };
  }, [git, params.flightId, visible, tick]);

  if (error) return <p className="git-note error">Could not read the changes: {error}</p>;
  if (summary === undefined) return <p className="git-note">Reading the changes...</p>;
  if (summary === null) return <p className="git-note">This folder is not in a git repository.</p>;

  const items = reviewItems(summary, params.which);
  const total =
    params.which === 'branch'
      ? summary.totals.branchFiles
      : summary.totals.staged + summary.totals.unstaged;
  const shown = open ?? new Set(items.slice(0, OPEN_AT_FIRST).map((i) => i.key));
  const closed = items.filter((i) => !shown.has(i.key));
  const send = async () => {
    if (!prompt || comments.length === 0) return;
    setSendNote(null);
    try {
      const out = await prompt([params.flightId], reviewPrompt(comments));
      if (out.sent.length > 0) {
        setComments([]);
        setSendNote('Sent the review to the flight.');
      } else {
        setSendNote('Not sent: the flight is not idle or done. Send it once its turn ends.');
      }
    } catch (err) {
      setSendNote(`Could not send the review: ${errorText(err)}`);
    }
  };
  // A branch diff (base..HEAD) changes only when HEAD does: the newest of the branch's commits.
  const headKey = params.which === 'branch' ? (summary.commits[0]?.sha ?? '') : undefined;
  const toggle = (key: string, to = !shown.has(key)) => {
    const next = new Set(shown);
    if (to) next.add(key);
    else next.delete(key);
    setOpen(next);
  };
  const jump = (key: string) => {
    toggle(key, true);
    requestAnimationFrame(() =>
      document
        .getElementById(`review-${params.flightId}-${key}`)
        ?.scrollIntoView({ block: 'start' }),
    );
  };

  if (items.length === 0) {
    return (
      <p className="git-note">
        {params.which === 'branch' ? 'The branch has no changes of its own.' : 'No changes.'}
      </p>
    );
  }
  return (
    <div className="review">
      <div className="review-head">
        <span>
          {items.length === total
            ? `${total} file${total === 1 ? '' : 's'}`
            : `The first ${items.length} of ${total} files`}
          {params.which === 'branch' && summary.base ? ` since ${summary.base}` : ''}
        </span>
        {closed.length > 0 && (
          <button
            type="button"
            className="link-button"
            title={`Open the next ${Math.min(OPEN_ALL_STEP, closed.length)} files' diffs`}
            onClick={() =>
              setOpen(new Set([...shown, ...closed.slice(0, OPEN_ALL_STEP).map((i) => i.key)]))
            }
          >
            {closed.length > OPEN_ALL_STEP ? `Open next ${OPEN_ALL_STEP}` : 'Open all'}
          </button>
        )}
        <button type="button" className="link-button" onClick={() => setOpen(new Set())}>
          Close all
        </button>
        {comments.length > 0 && prompt && (
          <button
            type="button"
            className="primary review-send"
            disabled={!canSend}
            title={
              canSend
                ? 'Type the comments into the flight as one prompt'
                : 'The flight is working: send once its turn ends'
            }
            onClick={() => void send()}
          >
            Send review ({comments.length})
          </button>
        )}
      </div>
      {sendNote && <p className="git-note">{sendNote}</p>}
      <ol className="review-index" aria-label="Files">
        {items.map((item) => (
          <li key={item.key}>
            <button type="button" className="link-button" onClick={() => jump(item.key)}>
              <span className={`kind kind-${item.file.kind}`}>{KIND_LETTER[item.file.kind]}</span>{' '}
              {item.file.path}
            </button>
          </li>
        ))}
      </ol>
      {items.map((item) => {
        const isOpen = shown.has(item.key);
        return (
          <section key={item.key} id={`review-${params.flightId}-${item.key}`}>
            <button
              type="button"
              className="review-file"
              aria-expanded={isOpen}
              onClick={() => toggle(item.key)}
            >
              <span aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
              <span className={`kind kind-${item.file.kind}`}>{KIND_LETTER[item.file.kind]}</span>
              <span className="file">{item.file.path}</span>
              <span className="dir">{item.label}</span>
            </button>
            {isOpen && (
              <ReviewDiff
                git={git}
                flightId={params.flightId}
                spec={item.spec}
                visible={visible}
                comments={comments.filter((c) => c.path === item.spec.path)}
                onComment={(c) => {
                  setSendNote(null);
                  setComments((all) => [...all, c]);
                }}
                onRemove={(c) => setComments((all) => all.filter((x) => x !== c))}
                {...(headKey !== undefined ? { refreshKey: headKey } : {})}
              />
            )}
          </section>
        );
      })}
    </div>
  );
}
