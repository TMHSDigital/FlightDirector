import { type DaemonConnection, errorText } from '@fd/shared';
import { useEffect, useState } from 'react';
import { drivingText } from './assistant';
import { unseen } from './attention';
import { DaemonClient } from './client';
import {
  flightActions,
  getConnection,
  getSettings,
  openSocket,
  postPageErrors,
  postTrace,
} from './daemon';
import { PROTECTED_MARK, useHandsOff } from './handsOff';
import { type KeptConnection, keepConnected } from './keepConnected';
import { flightLabel } from './layout';
import { setPageErrorSender } from './pageErrors';
import { STATUS_LABEL, StatusDot } from './StatusDot';
import { shownStatus } from './shownStatus';
import { useBoard } from './store';
import { Tile } from './Tile';
import { setUiTraceSender } from './uiTrace';

/** One flight in its own window (a pop-out), sharing the daemon with the board. */
export function Popout({ flightId }: { flightId: string }) {
  const [client, setClient] = useState<DaemonClient | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  // Until the daemon's first flight list arrives, the flight is not known to be gone.
  const [listed, setListed] = useState(false);
  const [focused, setFocused] = useState(document.hasFocus());
  const flight = useBoard((s) => s.flights.find((f) => f.id === flightId));
  const handsOff = useHandsOff(flightId);
  // Window control reaches pop-outs too: the banner shows here as on the board.
  const driving = useBoard((s) => s.assistantDriving);
  const drivingLine = useBoard((s) => drivingText(s.flights));

  useEffect(() => {
    let c: DaemonClient | undefined;
    let kept: KeptConnection | undefined;
    let gone = false;
    getConnection()
      .then((conn: DaemonConnection) => {
        if (gone) return;
        c = new DaemonClient(
          openSocket(conn),
          (flights) => {
            useBoard.setState({ flights });
            setListed(true);
          },
          undefined,
          () => {
            if (gone) return;
            setDisconnected(true);
            kept?.lost();
          },
          (settings) => useBoard.setState({ settings }),
          undefined,
          {
            onOpened: () => {
              kept?.opened();
              setDisconnected(false);
            },
          },
        );
        kept = keepConnected(() => c?.reopen(openSocket(conn)), window.fd.onPcAwake);
        setClient(c);
        // Its errors go to daemon.log (#463), and its events to the detailed trace, as the board's.
        setPageErrorSender((errors) => postPageErrors(conn, errors));
        setUiTraceSender((events) => postTrace(conn, events), 'popout');
        // For the tile's hotkeys and font size; later changes arrive on the socket.
        getSettings(conn).then(
          (settings) => useBoard.setState({ settings }),
          (err: unknown) => console.error('could not load settings:', err),
        );
      })
      .catch((err: unknown) => setError(errorText(err)));
    return () => {
      gone = true;
      kept?.dispose();
      c?.close();
    };
  }, []);

  useEffect(() => {
    const on = () => setFocused(true);
    const off = () => setFocused(false);
    window.addEventListener('focus', on);
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', off);
    };
  }, []);

  // The window title carries the status, so it reads in the taskbar too.
  useEffect(() => {
    if (flight) document.title = `${flightLabel(flight)} (${STATUS_LABEL[shownStatus(flight)]})`;
  }, [flight]);

  // Looking at a done or crashed flight marks it seen, as on the board.
  const hasNews = flight !== undefined && unseen(flight);
  useEffect(() => {
    if (client && focused && hasNews) client.seen(flightId);
  }, [client, focused, hasNews, flightId]);

  if (error) return <p className="app-status">Could not reach FlightDirector: {error}</p>;
  if (disconnected) {
    return <p className="app-status">Disconnected from FlightDirector. Connecting again...</p>;
  }
  if (!client || (!flight && !listed)) return <p className="app-status">Connecting...</p>;
  if (!flight) return <p className="app-status">This flight is no longer running.</p>;
  return (
    <div
      className="popout"
      // The Assistant's own pop-out is not its to use: window control refuses all of it. Nor is the
      // sign-in flight's (#482), nor a hands-off flight's (#538).
      {...(flight.role === 'assistant' || flight.signIn || handsOff ? PROTECTED_MARK : {})}
    >
      {driving && (
        <p
          className="board-notice board-assistant-note board-driving"
          role="status"
          data-assistant-protected
        >
          <span>{drivingLine}</span>
          <button
            type="button"
            className="primary"
            title="Stop what the Assistant is doing. Your own mouse or keyboard only stops it using the app."
            onClick={() => {
              window.fd.assistantInterrupted();
              getConnection()
                .then((conn) => flightActions(conn).interruptAssistant())
                .catch((err: unknown) => console.error('could not stop the Assistant:', err));
              useBoard.setState({ assistantDriving: false });
            }}
          >
            Stop
          </button>
        </p>
      )}
      <div className={`popout-head row-${flight.status}`}>
        <StatusDot status={shownStatus(flight)} />
        <span className="name">{flightLabel(flight)}</span>
        <span className="meta">{STATUS_LABEL[shownStatus(flight)]}</span>
        {flight.status === 'needs-you' && flight.notice && (
          <span className="notice">{flight.notice}</span>
        )}
      </div>
      <Tile client={client} flightId={flightId} focused={focused} />
    </div>
  );
}
