import {
  FEEDBACK_TITLE_MAX,
  type FeedbackKind,
  feedbackBody,
  feedbackUrl,
  feedbackWarnings,
} from '@fd/shared';
import { useState } from 'react';
import { useDialogFocus } from './dialogFocus';
import { useBoard } from './store';

const KINDS: { kind: FeedbackKind; label: string }[] = [
  { kind: 'bug', label: 'Bug' },
  { kind: 'idea', label: 'Idea' },
  { kind: 'other', label: 'Other' },
];

/** What the app adds to feedback: the version, Windows, and the view. Never a path or a name. */
export function feedbackDetails(version: string | null, userAgent: string, view: string): string {
  const windows = /Windows NT [\d.]+/.exec(userAgent)?.[0] ?? 'Windows';
  return [`FlightDirector ${version ?? 'version unknown'}`, windows, `View: ${view}`].join('\n');
}

/**
 * Send feedback (docs/SPEC.md, Feedback; #396): a kind, a title, and the text, then GitHub's own
 * new-issue page opens in the browser with all of it filled in. The user submits it there, as a
 * public issue under their own account; the app posts nothing. Only the user fills it in and
 * sends it: the dialog is protected from the Assistant's window control.
 */
export function FeedbackDialog({ view, onClose }: { view: string; onClose: () => void }) {
  const dialog = useDialogFocus<HTMLDivElement>();
  const version = useBoard((s) => s.update?.current ?? null);
  const [kind, setKind] = useState<FeedbackKind>('bug');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [withDetails, setWithDetails] = useState(true);
  const details = feedbackDetails(version, navigator.userAgent, view);
  const warnings = feedbackWarnings(`${title}\n${text}`);
  const ready = title.trim() !== '' && text.trim() !== '';
  const open = () => {
    window.fd.openExternal(
      feedbackUrl({ kind, title, text, details: withDetails ? details : null }),
    );
    onClose();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog; Cancel does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: Cancel is the keyboard path
    <div className="switcher-backdrop" onClick={onClose}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="settings feedback"
        role="dialog"
        aria-modal="true"
        aria-label="Send feedback"
        // A public post in the user's name: the Assistant's window control can neither type in
        // it nor send it (Enter in a field submits too), so the whole dialog is protected.
        data-assistant-protected
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="hotkeys-head">
          <span>Send feedback</span>
        </div>
        <form
          className="feedback-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) open();
          }}
        >
          <fieldset className="feedback-kinds">
            <legend>Kind</legend>
            {KINDS.map((k) => (
              <label key={k.kind}>
                <input
                  type="radio"
                  name="feedback-kind"
                  checked={kind === k.kind}
                  onChange={() => setKind(k.kind)}
                />
                {k.label}
              </label>
            ))}
          </fieldset>
          <input
            aria-label="Title"
            placeholder="Title"
            maxLength={FEEDBACK_TITLE_MAX}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <textarea
            aria-label="What happened, or what you want"
            placeholder={
              kind === 'bug'
                ? 'What you did, what happened, and what you expected'
                : 'What you want, and why'
            }
            rows={6}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {warnings.map((w) => (
            <p key={w} className="error">
              {w} Issues are public.
            </p>
          ))}
          <label className="feedback-details">
            <input
              type="checkbox"
              checked={withDetails}
              onChange={(e) => setWithDetails(e.target.checked)}
            />
            Add these details
          </label>
          <pre className="feedback-preview">{feedbackBody({ text: '', details }).trim()}</pre>
          <p className="muted">
            This opens GitHub's own new-issue page in your browser with this filled in. You read it
            and press Submit there: it is posted publicly, under your GitHub account. FlightDirector
            adds no paths, names, prompts, terminal text, or logs.
          </p>
          <div className="dialog-actions">
            <button type="button" className="quiet" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!ready}>
              Open on GitHub
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
