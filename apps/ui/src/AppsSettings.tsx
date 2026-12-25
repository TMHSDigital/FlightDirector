import { type ActsLogLine, type AppsState, errorText, MAX_APP_NAME, MAX_APPS } from '@fd/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { AppsApi } from './daemon';
import { relativeTime, useNow } from './time';

/**
 * Settings, Connected apps (docs/SPEC.md, Connected apps; #691): turn the link on or off, connect
 * an app with the digits it shows, typed or pasted, and remove apps. All of it is the user's
 * alone: window control refuses every control.
 */
export function AppsSettings({ api, shown }: { api: AppsApi; shown: boolean }) {
  const [state, setState] = useState<AppsState | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What went wrong while the pairing goes on, such as wrong digits: gone when it ends. */
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [digits, setDigits] = useState('');
  /** The app that was just connected. */
  const [connected, setConnected] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const now = useNow(30_000);
  const alive = useRef(true);
  const field = useRef<HTMLInputElement>(null);

  // Read while the page shows: an app that asks, connects, or goes shows up without a click.
  useEffect(() => {
    if (!shown) return;
    alive.current = true;
    const read = () =>
      api.get().then(
        (next) => {
          if (alive.current) setState(next);
        },
        (err: unknown) => {
          if (alive.current) setError(errorText(err));
        },
      );
    void read();
    const timer = setInterval(read, 1000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [shown, api]);

  const asking = state?.pairing?.app ?? null;
  useEffect(() => {
    if (asking === null || !shown) return;
    setDigits('');
    field.current?.focus();
  }, [asking, shown]);

  const run = async (act: () => Promise<AppsState>) => {
    setBusy(true);
    setError(null);
    setRefused(null);
    setConnected(null);
    try {
      const next = await act();
      if (alive.current) setState(next);
    } catch (err) {
      if (!alive.current) return;
      setDigits('');
      field.current?.focus();
      const next = await api.get().catch(() => null);
      if (!alive.current) return;
      if (next) setState(next);
      (next?.pairing ? setRefused : setError)(errorText(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  if (!state) return <p className="muted">{error ?? 'Reading connected apps...'}</p>;
  const { pairing } = state;
  return (
    <div className="phone-settings" data-assistant-private="Settings, Connected apps">
      <label className="row">
        <input
          type="checkbox"
          checked={state.on}
          // Not disabled, which would take the focus from it.
          aria-disabled={busy}
          onChange={(e) => {
            const on = e.target.checked;
            if (!busy) void run(() => api.setOn(on));
          }}
        />
        Let connected apps look in
      </label>
      <p className="muted">
        Another app on this PC, such as a personal assistant, can then show your flights: their
        names, projects, and status, what waits for you with the command or question, and the start
        of Claude's last message. It gets no other terminal text, and no folder paths except where a
        command or message names one. It cannot change anything, except what you turn on for it
        below: answers to cards, and flights by voice. Only apps you connect here get in, and only
        from this PC.
      </p>
      {state.error && (
        <p className="error" role="alert">
          Apps cannot connect: {state.error}
        </p>
      )}
      {state.notice && (
        <div className="row" role="alert">
          <p className="error">{state.notice}</p>
          <button type="button" disabled={busy} onClick={() => void run(api.dismissNotice)}>
            Dismiss
          </button>
        </div>
      )}
      {state.on && (
        <>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (label !== null)
                void run(() => api.setLabel(label.trim())).then(() => setLabel(null));
            }}
          >
            <label htmlFor="apps-label">Apps call this computer</label>
            <input
              id="apps-label"
              value={label ?? state.label}
              maxLength={MAX_APP_NAME}
              spellCheck={false}
              onChange={(e) => setLabel(e.target.value)}
            />
            {label !== null && label !== state.label && (
              <button type="submit" disabled={busy || !label.trim()}>
                Save
              </button>
            )}
          </form>
          <h4>Apps</h4>
          {state.apps.length === 0 && !pairing && <p className="muted">No app is connected.</p>}
          {state.apps.length > 0 && (
            <ul className="phone-devices">
              {state.apps.map((a) => (
                <li key={a.id}>
                  <span className="phone-device-name">{a.name}</span>
                  <span className="muted">
                    {a.connected
                      ? 'connected now'
                      : a.lastSeenAt
                        ? `last here ${relativeTime(a.lastSeenAt, now)}`
                        : 'not here yet'}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Remove ${a.name}`}
                    title="Forget this app: its connection closes at once and it must be connected again"
                    onClick={() => void run(() => api.remove(a.id))}
                  >
                    Remove
                  </button>
                  <AppSwitch
                    label="Answer cards by voice"
                    on={a.answers}
                    busy={busy}
                    set={(on) => void run(() => api.setSwitch(a.id, 'answers', on))}
                  >
                    {a.name} reads out what a flight asks and passes on your spoken answer. A plan
                    still needs a click to approve. FlightDirector cannot hear you, so it trusts{' '}
                    {a.name} to send only what you said.
                  </AppSwitch>
                  <AppSwitch
                    label="Message, start, and stop flights by voice"
                    on={a.steers}
                    busy={busy}
                    set={(on) => void run(() => api.setSwitch(a.id, 'steers', on))}
                  >
                    {a.name} passes on what you tell a flight, starts one in a recent folder, and
                    stops or ends one. It is done at once, and {a.name} says what was done; "never
                    mind" takes a message or a start back. FlightDirector trusts {a.name} to send
                    only what you said.
                  </AppSwitch>
                </li>
              ))}
            </ul>
          )}
          <ActsList api={api} />
          {pairing ? (
            <form
              className="phone-pairing"
              onSubmit={(e) => {
                e.preventDefault();
                if (digits.length !== 6 || busy) return;
                void run(async () => {
                  const next = await api.digits(digits);
                  setConnected(asking);
                  return next;
                });
              }}
            >
              {asking === null ? (
                <p role="status">
                  Go to the other app and choose to connect to FlightDirector there. Then come back
                  here with the six digits it shows. You have five minutes.
                </p>
              ) : (
                <>
                  <p>
                    A program that says it is <strong>{asking}</strong> wants to see your flights.
                    Type or paste the six digits that {asking} shows. If it shows none, cancel.
                  </p>
                  <div className="row">
                    <label htmlFor="apps-digits">Six digits</label>
                    <input
                      id="apps-digits"
                      ref={field}
                      className="apps-digits"
                      value={digits}
                      inputMode="numeric"
                      autoComplete="off"
                      // No maxLength: it would cut a pasted "123 456" short.
                      // Not disabled, which would take the focus from it.
                      readOnly={busy}
                      onChange={(e) => setDigits(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    />
                    <button
                      type="submit"
                      className="primary"
                      disabled={busy || digits.length !== 6}
                    >
                      Connect
                    </button>
                  </div>
                  {pairing.triesLeft < 3 && (
                    <p className="muted">Tries left: {pairing.triesLeft}.</p>
                  )}
                </>
              )}
              {refused && (
                <p className="error" role="alert">
                  {refused}
                </p>
              )}
              <div className="row">
                <button type="button" onClick={() => void run(api.cancelPairing)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              {connected && (
                <p role="status">
                  {connected} is connected. Go back to {connected}.
                </p>
              )}
              {state.ended && (
                <p className="error" role="alert">
                  No app was connected. {state.ended}
                </p>
              )}
              <div className="row">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !state.listening || state.apps.length >= MAX_APPS}
                  title={
                    state.apps.length >= MAX_APPS
                      ? `At most ${MAX_APPS} apps can be connected`
                      : undefined
                  }
                  onClick={() => void run(api.startPairing)}
                >
                  Connect an app
                </button>
              </div>
            </>
          )}
        </>
      )}
      {error && error !== state.ended && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** What the app said of the voice it heard. */
const VOICE = {
  user: 'your voice',
  unsure: 'not sure whose voice',
  off: 'voice not checked',
} as const;

/** What apps did or tried, the newest first; nothing shows while there is nothing. */
function ActsList({ api }: { api: AppsApi }) {
  const [lines, setLines] = useState<ActsLogLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    const read = () =>
      api.actsLog().then(
        (next) => here && setLines(next),
        () => {},
      );
    void read();
    const timer = setInterval(read, 5000);
    return () => {
      here = false;
      clearInterval(timer);
    };
  }, [api]);
  if (lines.length === 0) return null;
  return (
    <details>
      <summary>What apps did ({lines.length})</summary>
      <button
        type="button"
        onClick={() =>
          void api.clearActsLog().then(
            () => {
              setLines([]);
              setError(null);
            },
            (err: unknown) => setError(errorText(err)),
          )
        }
      >
        Clear
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <ul className="app-acts-list">
        {lines.map((line) => (
          <li key={`${line.at} ${line.text}`}>
            <span className="muted">
              {new Date(line.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
            </span>{' '}
            {line.app}: {line.text}
            {line.refused && <span className="muted"> (not done: {line.refused})</span>}
            {line.read && <blockquote>{line.read}</blockquote>}
            {line.heard !== undefined && (
              <span className="muted">
                Heard: "{line.heard}"{line.voice && ` (${VOICE[line.voice]})`}
              </span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** One of the user's switches for one app, with what it means while it is on. */
function AppSwitch(props: {
  label: string;
  on: boolean;
  busy: boolean;
  set: (on: boolean) => void;
  children: ReactNode;
}) {
  const { label, on, busy, set, children } = props;
  return (
    <>
      <label className="row app-answers">
        <input
          type="checkbox"
          checked={on}
          // Not disabled, which would take the focus from it.
          aria-disabled={busy}
          onChange={(e) => {
            if (!busy) set(e.target.checked);
          }}
        />
        {label}
      </label>
      {on && <p className="muted app-answers">{children}</p>}
    </>
  );
}
