import {
  errorText,
  MAX_PHONES,
  PHONE_SERVE_PORT,
  PhoneServeStatus,
  type PhoneState,
  serveCommand,
} from '@fd/shared';
import qrcode from 'qrcode-generator';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PhoneApi } from './daemon';
import { inFours } from './phone';
import { relativeTime, useNow } from './time';

/** The pairing address as a QR code: dark squares on Live, so a phone camera reads it. */
function PairingQr({ url }: { url: string }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) if (qr.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
    }
    return { size: count, path: d };
  }, [url]);
  return (
    <svg
      className="phone-qr"
      viewBox={`-2 -2 ${size + 4} ${size + 4}`}
      role="img"
      aria-label="Pairing code for your phone's camera"
    >
      <rect x="-2" y="-2" width={size + 4} height={size + 4} fill="#e9ecef" />
      <path d={path} fill="#0a0b0d" />
    </svg>
  );
}

/**
 * Settings, Devices (docs/SPEC.md, Device access): turn device access on or off, point Tailscale
 * Serve at it, pair a phone with a QR code and confirm it, and remove phones. All of it is the
 * user's alone: it decides who else controls the app, so window control refuses every control.
 */
export function PhoneSettings({ phone, shown }: { phone: PhoneApi; shown: boolean }) {
  const [state, setState] = useState<PhoneState | null>(null);
  const [serve, setServe] = useState<PhoneServeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const now = useNow(30_000);
  const alive = useRef(true);

  const readServe = useCallback(async () => {
    const parsed = PhoneServeStatus.safeParse(await window.fd.phoneServeStatus());
    if (alive.current && parsed.success) setServe(parsed.data);
  }, []);
  // While the page shows, what the daemon holds is read every two seconds: a phone that gives the
  // code, connects, or is seen shows up here without a click.
  useEffect(() => {
    if (!shown) return;
    alive.current = true;
    const read = () =>
      phone.get().then(
        (next) => {
          if (alive.current) setState(next);
        },
        (err: unknown) => {
          if (alive.current) setError(errorText(err));
        },
      );
    void read();
    void readServe();
    const timer = setInterval(read, 2000);
    const serveTimer = setInterval(() => void readServe(), 10_000);
    return () => {
      alive.current = false;
      clearInterval(timer);
      clearInterval(serveTimer);
    };
  }, [shown, phone, readServe]);

  // Nothing is set once the page has closed meanwhile (#498).
  const run = async (act: () => Promise<PhoneState>): Promise<string | null> => {
    setBusy(true);
    setError(null);
    let failed: string | null = null;
    try {
      const next = await act();
      if (alive.current) setState(next);
    } catch (err) {
      failed = errorText(err);
      if (alive.current) setError(failed);
    } finally {
      if (alive.current) setBusy(false);
    }
    return failed;
  };
  /** Turn Tailscale Serve on or off; the error it ended with, or null. Never leaves it busy. */
  const changeServe = async (on: boolean): Promise<string | null> => {
    setBusy(true);
    setError(null);
    let failed: string | null = null;
    try {
      const parsed = PhoneServeStatus.safeParse(await window.fd.phoneServe(on));
      if (parsed.success) {
        if (alive.current) setServe(parsed.data);
        if (parsed.data.error) failed = `Tailscale: ${parsed.data.error}`;
      }
    } catch (err) {
      failed = `Tailscale: ${errorText(err)}`;
    } finally {
      if (alive.current) {
        setError(failed);
        setBusy(false);
      }
    }
    return failed;
  };
  const turnOff = async () => {
    // Stop Serve first, while the daemon can still say which port it was pointed at.
    const serveFailed = serve?.serving ? await changeServe(false) : null;
    const offFailed = await run(() => phone.setEnabled(false));
    // What Tailscale said stays in sight: Serve may still point at the old port (#498).
    if (serveFailed && alive.current) {
      setError(offFailed ? `${serveFailed} ${offFailed}` : serveFailed);
    }
    void readServe();
  };

  if (!state) {
    return <p className="muted">{error ?? 'Reading device access...'}</p>;
  }
  const pairUrl = state.pairing && serve?.url ? `${serve.url}/#pair=${state.pairing.code}` : null;
  const command = state.port !== null ? serveCommand(state.port) : null;
  return (
    <div
      className="phone-settings"
      data-assistant-protected
      // Its address, its phones, and a pairing code: not the Assistant's to see either.
      data-assistant-private="Settings, Devices"
    >
      <p className="phone-unstable">
        <strong>Usable but unstable.</strong> Device access is new. The page works, but it is
        awkward by touch and has rough edges. Expect glitches, and tell us what you find.
      </p>
      <label className="row">
        <input
          type="checkbox"
          checked={state.enabled}
          disabled={busy}
          onChange={(e) =>
            void (e.target.checked ? run(() => phone.setEnabled(true)).then(readServe) : turnOff())
          }
        />
        Turn on device access
      </label>
      <p className="muted">
        Use FlightDirector from your phone, or from another PC's browser, over your own Tailscale
        network. A paired device can do what you can do here: watch and type into flights, answer
        permission cards, approve plans, start and stop flights, and talk to the Assistant.
        Settings, the Assistant's level, and pairing stay at this PC. Nothing is reachable from the
        public internet, and it is off until you turn it on.
      </p>
      {state.error && <p className="error">The listener for devices is not up: {state.error}</p>}
      {/* The page is only looked for once the listener starts, so nothing is wrong before (#744). */}
      {state.enabled && !state.error && state.port === null && (
        <p className="muted" role="status">
          Starting...
        </p>
      )}
      {state.enabled && state.port !== null && !state.page && (
        <p className="error">
          The page for devices was not found in this FlightDirector, so there is nothing to open.
        </p>
      )}

      {state.enabled && (
        <>
          <h4>1. Tailscale</h4>
          {serve === null ? (
            <p className="muted">Looking for Tailscale...</p>
          ) : !serve.installed ? (
            <p className="muted">
              Tailscale was not found on this PC. Install it here and on your other device, sign
              both in to the same tailnet, then come back.
            </p>
          ) : serve.serving ? (
            <p className="muted">
              Tailscale sends <strong>{serve.url}</strong> to FlightDirector.
              {serve.funnel &&
                ' Funnel is on for that port: FlightDirector refuses whatever comes through it, but turn it off in Tailscale.'}
            </p>
          ) : (
            <>
              <p className="muted">
                Tailscale has to send https on port {PHONE_SERVE_PORT} of this PC's tailnet name to
                FlightDirector. FlightDirector can run the one command for you, or you can run it
                yourself:
              </p>
              {command && <pre className="phone-command">{command}</pre>}
              <div className="row">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || state.port === null}
                  title="FlightDirector runs this one command, and its opposite when you turn device access off. It changes nothing else in Tailscale."
                  onClick={() => void changeServe(true)}
                >
                  Set up for me
                </button>
                <button
                  type="button"
                  disabled={!command}
                  onClick={() => {
                    if (!command) return;
                    void navigator.clipboard.writeText(command).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    });
                  }}
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
                <button type="button" disabled={busy} onClick={() => void readServe()}>
                  Check again
                </button>
              </div>
            </>
          )}

          <h4>2. Devices</h4>
          {state.devices.length === 0 && !state.pairing && (
            <p className="muted">No device is paired.</p>
          )}
          {state.devices.length > 0 && (
            <ul className="phone-devices">
              {state.devices.map((d) => (
                <li key={d.id}>
                  <span className="phone-device-name">{d.name}</span>
                  <span className="muted">
                    {d.login} ·{' '}
                    {d.connected > 0
                      ? 'connected now'
                      : d.lastSeenAt
                        ? `last seen ${relativeTime(d.lastSeenAt, now)}`
                        : 'not seen yet'}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    title="Forget this device: its connections close at once and it must pair again"
                    onClick={() => void run(() => phone.remove(d.id))}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          {state.pairing ? (
            <div className="phone-pairing">
              {state.pairing.waiting ? (
                <>
                  <p>
                    A device wants to pair. It will be able to do what you can do here. Allow it
                    only if you are pairing it right now, and this is your login.
                  </p>
                  <dl className="phone-waiting">
                    <dt>Tailnet login</dt>
                    <dd>
                      <bdi>{state.pairing.waiting.login}</bdi>
                    </dd>
                    <dt>It calls itself</dt>
                    <dd>
                      <bdi>{state.pairing.waiting.name}</bdi>
                    </dd>
                  </dl>
                  <div className="row">
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => void run(() => phone.confirm(true))}
                    >
                      Allow
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void run(() => phone.confirm(false))}
                    >
                      Refuse
                    </button>
                  </div>
                </>
              ) : pairUrl ? (
                <>
                  <PairingQr url={pairUrl} />
                  <p className="muted">
                    On a phone, scan this with its camera, with Tailscale on. The code works once,
                    for five minutes. Then confirm the device here.
                  </p>
                  <p className="muted">
                    On another PC, with Tailscale on, open <strong>{serve?.url}</strong> in its
                    browser and type this code:
                  </p>
                  <p className="phone-code">{inFours(state.pairing.code)}</p>
                </>
              ) : (
                <p className="muted">
                  Set up Tailscale above first: the code holds this PC's tailnet address.
                </p>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => phone.cancelPairing())}
              >
                Cancel pairing
              </button>
            </div>
          ) : (
            <div className="row">
              {state.pairingEnded && (
                <p className="muted" role="status">
                  The last pairing code went away: {state.pairingEnded}.
                </p>
              )}
              <button
                type="button"
                className="primary"
                disabled={busy || !serve?.serving || state.devices.length >= MAX_PHONES}
                title={
                  state.devices.length >= MAX_PHONES
                    ? `At most ${MAX_PHONES} devices can be paired`
                    : !serve?.serving
                      ? 'Set up Tailscale first'
                      : 'Show a code to scan with a phone or type on another PC'
                }
                onClick={() => void run(() => phone.startPairing())}
              >
                Pair a device
              </button>
              {state.devices.length > 1 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm('Remove every paired device?')) {
                      void run(() => phone.removeAll());
                    }
                  }}
                >
                  Remove all
                </button>
              )}
            </div>
          )}
          <p className="muted">
            A paired device is as powerful as sitting at this PC. If you lose one, remove it here at
            once. Do not pair a PC that other people use.
          </p>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
