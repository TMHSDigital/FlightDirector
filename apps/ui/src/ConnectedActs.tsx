import { type ActsState, errorText } from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import type { AppsApi } from './daemon';
import { useDialogFocus } from './dialogFocus';
import { useBoard } from './store';
import { useNow } from './time';

/** What is left, in words: hours and minutes, or minutes. */
export function leftText(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
}

/**
 * What a connected app may do (docs/SPEC.md, Connected apps, Acting; #691): its question for the
 * user, a bar that stays while it may act, a word on each thing it did, and why an Allow ended
 * that looked wrong. All of it is the user's alone, so window control refuses every control.
 */
export function ConnectedActs({ api, open }: { api: AppsApi; open: (flightId: string) => void }) {
  const state = useBoard((s) => s.appActs);
  // The daemon says what is left; from there this counts by itself.
  const [heard, setHeard] = useState({ state, at: Date.now() });
  if (heard.state !== state) setHeard({ state, at: Date.now() });
  const now = useNow(10_000);
  const [ended, setEnded] = useState(false);
  const [said, setSaid] = useState<number | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);
  const last = state?.last ?? null;
  const n = last?.n ?? null;
  useEffect(() => {
    if (n === null) return;
    setSaid(n);
    const timer = setTimeout(() => setSaid(null), 12_000);
    return () => clearTimeout(timer);
  }, [n]);
  if (!state) return null;
  const gone = Math.max(0, now - heard.at);
  return (
    <div data-assistant-protected="what a connected app may do">
      {state.open && (
        <div className="board-notice app-acts-bar" role="status">
          <span>
            <strong>{state.open.name} may act.</strong> {leftText(state.open.left - gone)} left.{' '}
            {state.open.done === 1 ? '1 thing done.' : `${state.open.done} things done.`}
          </span>
          <button
            type="button"
            disabled={ended}
            onClick={() => {
              setEnded(true);
              void api
                .endActs()
                .catch(() => {})
                .finally(() => setEnded(false));
            }}
          >
            End now
          </button>
        </div>
      )}
      {last && said === last.n && (
        <div className="board-notice app-acts-bar" role="status">
          <span>{last.text}</span>
          {last.flight && (
            <button type="button" onClick={() => last.flight && open(last.flight)}>
              Open
            </button>
          )}
        </div>
      )}
      {state.note && (
        <div className="board-notice app-acts-bar" role="alert">
          <span>
            {state.note.text} It was stopped, and cannot ask again until you let it. If you did not
            expect this, remove it in Settings, Connected apps.
            {noteError && <strong> {noteError}</strong>}
          </span>
          <button
            type="button"
            // So a press of Enter on it can be told from one a program made up.
            onFocus={() => void api.actsFieldFocused(true).catch(() => {})}
            onBlur={() => void api.actsFieldFocused(false).catch(() => {})}
            onClick={() =>
              void api.letAskAgain().then(
                () => setNoteError(null),
                (err: unknown) => setNoteError(errorText(err)),
              )
            }
          >
            Let it ask again
          </button>
        </div>
      )}
      {state.ask && <AskToAct ask={state.ask} api={api} />}
    </div>
  );
}

/** The question: may this app act? Only the digits it shows, typed on the keyboard, say yes. */
function AskToAct({ ask, api }: { ask: NonNullable<ActsState['ask']>; api: AppsApi }) {
  const dialog = useDialogFocus<HTMLFormElement>();
  const field = useRef<HTMLInputElement>(null);
  const [digits, setDigits] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    field.current?.focus();
    // Hidden or gone, the field may never say that it lost the focus.
    return () => void api.actsFieldFocused(false).catch(() => {});
  }, [api]);
  const allow = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.allowActs(digits);
    } catch (err) {
      setError(errorText(err));
      setDigits('');
      field.current?.focus();
    } finally {
      setBusy(false);
    }
  };
  const refuse = () => void api.endActs().catch(() => {});
  return (
    <div className="switcher-backdrop">
      <form
        ref={dialog}
        tabIndex={-1}
        className="settings feedback"
        role="dialog"
        aria-modal="true"
        aria-label={`Let ${ask.name} act?`}
        onKeyDown={(e) => {
          if (e.key === 'Escape') refuse();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (/^\d{6}$/.test(digits) && !busy) void allow();
        }}
      >
        <div className="hotkeys-head">
          <span>Let {ask.name} act?</span>
        </div>
        <div className="feedback-form">
          <p>
            Until {ask.name} or FlightDirector closes, for at most 8 hours, {ask.name} may prompt,
            start, and stop flights and pass on your answers to questions, each after your click in{' '}
            {ask.name}. It can never answer a permission.
          </p>
          <p>
            Do this only if you have just asked for it in {ask.name}. Type the six digits that{' '}
            {ask.name} shows. If it shows none, choose Don't allow.
          </p>
          <p className="muted app-acts-file">
            The program that asks: {ask.file}, running since{' '}
            {new Date(ask.runsSince).toLocaleString([], {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </p>
          {ask.otherFile && (
            <p className="error" role="alert">
              This is not the program that you allowed last time.
            </p>
          )}
          <div className="row">
            <label htmlFor="app-acts-digits">Six digits</label>
            <input
              id="app-acts-digits"
              ref={field}
              className="apps-digits"
              value={digits}
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              // Not disabled, which would take the focus from it.
              readOnly={busy}
              onFocus={() => void api.actsFieldFocused(true).catch(() => {})}
              onBlur={() => void api.actsFieldFocused(false).catch(() => {})}
              onChange={(e) => setDigits(e.target.value.replace(/\D/g, ''))}
            />
          </div>
          <p className="muted">
            Type them here, on your keyboard. Pasting does not count.
            {ask.triesLeft < 3 && ` Tries left: ${ask.triesLeft}.`} Some touchpads do not count as a
            mouse, and then {ask.name} cannot act.
          </p>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="row">
            <button type="submit" disabled={busy || digits.length !== 6}>
              Allow
            </button>
            <button type="button" onClick={refuse}>
              Don't allow
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
