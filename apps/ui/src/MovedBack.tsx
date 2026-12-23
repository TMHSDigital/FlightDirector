import type { BackBranch, BackPlan, MovedBackStatus } from '@fd/shared';
import { Files } from './MovedDialog';

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One packed branch beside the folder's own, in words. */
export function branchText(b: BackBranch): string {
  const on = b.made ? `, on ${b.made}` : '';
  const more = count(b.ahead, 'new commit');
  if (b.is === 'same') return `${b.name}: the same here`;
  if (b.is === 'new') {
    return b.made ? `${b.name}: not here until now${on}` : `${b.name}: its commits are all here`;
  }
  if (b.is === 'ahead') return `${b.name}: ${more}${on}`;
  if (b.is === 'behind') {
    return `${b.name}: nothing new; this folder has ${count(b.behind, 'more commit')}`;
  }
  return `${b.name}: ${more} there and ${count(b.behind, 'other commit')} here${on}`;
}

const HOW = { new: 'New: ', changed: 'Changed: ', gone: 'Gone: ' } as const;
const rest = (more: number) => (more > 0 ? [`and ${more} more`] : []);

/**
 * Moved work back in its project (docs/SPEC.md, Moving to another computer; #690): the branches
 * that were added, how the files differ, and the switch, which waits for the user's yes.
 */
export function MovedBack({
  status,
  busy,
  onAgain,
  onSwitch,
}: {
  status: MovedBackStatus;
  busy: boolean;
  onAgain: () => void;
  onSwitch: (state: string) => void;
}) {
  const { added, plan } = status;
  if (!added) return null;
  return (
    <form
      className="feedback-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (plan?.why === null && !busy) onSwitch(plan.state);
      }}
    >
      <p role="status">
        Added to <strong className="move-path">{status.path}</strong> as branches. Your files and
        your own branches are as they were.
      </p>
      <section className="move-list" aria-label="What was added">
        <h3>Commits</h3>
        <ul className="move-facts">
          {added.branches.map((b) => (
            <li key={b.name}>{branchText(b)}</li>
          ))}
          {added.uncommitted && <li>Uncommitted changes and new files: on {added.uncommitted}</li>}
          {added.stashes.map((s) => (
            <li key={s.name}>
              Stash {s.message}: on {s.name}
            </li>
          ))}
        </ul>
        <Files title="Not in the file" files={added.leftOut} />
        {plan && (
          <Files
            title={`Files that differ from this folder: ${plan.changed}`}
            files={[
              ...plan.files.map((f) => `${HOW[f.how]}${f.path}`),
              ...rest(plan.changed - plan.files.length),
            ]}
          />
        )}
      </section>
      {plan?.why === null ? (
        <Switch plan={plan} />
      ) : (
        plan && (
          <div className="handoff-warning">
            <p>
              <strong>The folder was not switched.</strong> {plan.why} The work is on the branches
              above: compare and merge it yourself, or ask a flight to.
            </p>
          </div>
        )
      )}
      {status.error && (
        <p className="error" role="alert">
          {status.error}
        </p>
      )}
      <div className="feedback-actions">
        {plan && (
          <button type="button" disabled={busy} onClick={onAgain}>
            Look again
          </button>
        )}
        {plan?.why === null && (
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Working...' : 'Switch the folder'}
          </button>
        )}
      </div>
    </form>
  );
}

function Switch({ plan }: { plan: BackPlan }) {
  return (
    <section className="move-list" aria-label="Switch the folder">
      <h3>Switch the folder to it?</h3>
      <p>
        The folder is as it was when it was packed, so {plan.branch} can move forward to the moved
        work, with its uncommitted changes in the files.
        {plan.keeps && ' What the files hold now is kept as a branch first.'}
      </p>
      <Files
        title={`Ignored files to add, missing here: ${plan.add.length + plan.more.add}`}
        files={[...plan.add, ...rest(plan.more.add)]}
      />
      <Files
        title={`Ignored files that differ, left as they are here: ${plan.differ.length + plan.more.differ}`}
        files={[...plan.differ, ...rest(plan.more.differ)]}
      />
      <Files
        title={`Ignored files not added: ${plan.notAdded.length + plan.more.notAdded}`}
        files={[...plan.notAdded, ...rest(plan.more.notAdded)]}
      />
      {plan.runs.length > 0 && (
        <div className="handoff-warning">
          <p>
            These files change with it. They can make git or Claude Code run commands here. Look at
            them first, on the branches above, if you did not write them:
          </p>
          <ul className="move-files">
            {plan.runs.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
