import { errorText, type MissionInfo, type MissionPlan } from '@fd/shared';
import { useState } from 'react';
import { UsageNote } from './UsageMeter';

/**
 * A Director's proposed plan, waiting for the user (docs/SPEC.md, Flight Director, step 2): the
 * summary and each member's task and files, with Approve (members may start) and Change...
 * (the user's words go to the Director, which proposes again).
 */
export function PlanCard({
  mission,
  onApprove,
  onChange,
}: {
  mission: MissionInfo;
  /** Approves the plan shown here, and no other. */
  onApprove: (plan: MissionPlan) => Promise<void>;
  onChange: (text: string) => Promise<void>;
}) {
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const plan = mission.plan;
  if (!plan) return null;
  // Changes were asked for: this plan waits for the Director's changed one (#556, #575).
  const waiting = mission.changesAskedAt !== undefined;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="plan-card" aria-label={`${mission.name} plan`}>
      <div className="plan-title">
        Plan: {plan.members.length} member{plan.members.length === 1 ? '' : 's'}
      </div>
      {plan.summary && <p className="plan-summary">{plan.summary}</p>}
      {waiting && (
        <p className="plan-waiting muted" role="status">
          Waiting for the Director's changed plan. You can approve that one when it comes.
        </p>
      )}
      {!waiting && mission.reapprove && (
        <p className="plan-waiting muted">
          This plan replaces one you approved. Approve it before the Director starts more members.
        </p>
      )}
      <ul className="plan-members">
        {plan.members.map((m) => (
          <li key={m.name}>
            <span className="plan-member">
              <strong>{m.name}</strong> {m.task}
            </span>
            {m.owns.length > 0 && <span className="plan-owns">owns {m.owns.join(', ')}</span>}
          </li>
        ))}
      </ul>
      {changing ? (
        <form
          className="plan-change"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            void run(async () => {
              await onChange(text.trim());
              setText('');
              setChanging(false);
            });
          }}
        >
          <textarea
            rows={3}
            value={text}
            aria-label="What to change in the plan"
            placeholder="For example: Put the docs in the api member, and keep the form out of src/routes."
            // biome-ignore lint/a11y/noAutofocus: opened on request, ready to type
            autoFocus
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setChanging(false);
            }}
          />
          <div className="row">
            <button
              type="submit"
              className="primary"
              disabled={busy || !text.trim()}
              title="Send this to the Director; it proposes a new plan"
            >
              Send
            </button>
            <button type="button" onClick={() => setChanging(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <UsageNote />
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={busy || waiting}
              title={
                waiting
                  ? "Changes were asked for: approve the Director's changed plan once it comes"
                  : 'Let the Director start these members. Nothing starts before you approve.'
              }
              onClick={() => void run(() => onApprove(plan))}
            >
              Approve
            </button>
            <button
              type="button"
              disabled={busy}
              title="Tell the Director what to do differently; it proposes again"
              onClick={() => setChanging(true)}
            >
              Change...
            </button>
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
