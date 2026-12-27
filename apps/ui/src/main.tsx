// First: on a phone it stands in for the preload, which everything below expects.
import './phone';
import '@xterm/xterm/css/xterm.css';
import 'dockview-react/dist/styles/dockview.css';
import './styles.css';
import {
  assistantEnabled,
  errorText,
  type FlightInfo,
  GLOBAL_ACTIONS,
  HotkeyAction,
  type LayoutsState,
  MAX_FLIGHT_CARDS,
  type PastConversation,
  PERMISSION_HOLD_MS,
  QUESTION_HOLD_MS,
  resolveHotkeys,
  type Settings,
} from '@fd/shared';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { installAssistantDrive, mainDriving } from './assistantDrive';
import { Board, type Resume } from './Board';
import { DaemonClient } from './client';
import { appendLog, mergeLog } from './constellation';
import {
  addFlight,
  dismissOneResumable,
  dismissResumable,
  ensureDevFlights,
  type FlightActions,
  flightActions,
  getConnection,
  getLayouts,
  getPreflight,
  getResumable,
  getSettings,
  gitApi,
  type LaunchApi,
  launchApi,
  openSocket,
  postPageErrors,
  postTrace,
  putLayouts,
  putSettings,
  resumeFlight,
} from './daemon';
import { withDaemonError } from './daemonError';
import { ErrorBoundary } from './ErrorBoundary';
import { timedOutCards } from './expiredCards';
import type { GitApi } from './GitPanel';
import { latestOnce, saveQueue } from './inOrder';
import { type KeptConnection, keepConnected } from './keepConnected';
import { PhonePair } from './PhonePair';
import { Popout } from './Popout';
import { reportPageError, setPageErrorSender } from './pageErrors';
import { flightsPushed } from './pendingClose';
import { onPhone, phoneToken } from './phone';
import { settingsSync } from './settingsSync';
import { useBoard } from './store';
import { Tooltips } from './Tooltips';
import { setUiTraceSender, traceUi } from './uiTrace';

type State =
  | { kind: 'loading' }
  | {
      kind: 'ready';
      client: DaemonClient;
      saveLayouts: (state: LayoutsState) => void;
      addFlight: (conversation?: PastConversation) => Promise<FlightInfo | null>;
      launches: LaunchApi;
      actions: FlightActions;
      resume: Resume;
      git: GitApi;
      saveSettings: (settings: Settings) => Promise<void>;
    }
  | { kind: 'error'; message: string };

// Window control for the Assistant (docs/SPEC.md, Assistant): this window answers Electron main
// about its own controls, tells it when the user takes over, and shows when it is being driven.
let stoodDown: ReturnType<typeof setTimeout> | undefined;
installAssistantDrive(() => {
  window.fd.assistantInterrupted();
  // The banner goes at once: what took its place says why, for a few seconds (#693).
  useBoard.setState({ assistantStoodDown: true });
  clearTimeout(stoodDown);
  stoodDown = setTimeout(() => useBoard.setState({ assistantStoodDown: false }), 6000);
});
// An error the page did not catch goes to daemon.log (#463), and into the detailed trace when it
// is on.
window.addEventListener('error', (e) => {
  reportPageError('error', e.error ?? e.message);
  traceUi('page', 'error', {}, { message: e.message, at: `${e.filename}:${e.lineno}` });
});
window.addEventListener('unhandledrejection', (e) => {
  reportPageError('unhandled rejection', e.reason);
  traceUi('page', 'unhandled rejection', {}, { message: String(e.reason).slice(0, 300) });
});
window.fd.onAssistantDriving((on) => {
  useBoard.setState({ assistantDriving: on === true });
  mainDriving(on === true);
});

function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  // Bumped by Retry after a failed start, to run the load again.
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt only triggers another load
  useEffect(() => {
    let cancelled = false;
    let client: DaemonClient | undefined;
    let kept: KeptConnection | undefined;
    (async () => {
      const conn = await getConnection();
      const [layouts, resumable, settings] = await Promise.all([
        // A phone lays its board out afresh: the PC's layout is the PC's, and is never saved over.
        onPhone ? Promise.resolve<LayoutsState>({ last: null, saved: [] }) : getLayouts(conn),
        getResumable(conn),
        getSettings(conn),
        ensureDevFlights(conn),
      ]);
      if (cancelled) return;
      useBoard.setState({ layouts, resumable, settings, disconnected: false });
      // The page's own events for the detailed trace; a phone has no route for them.
      if (!onPhone) {
        setUiTraceSender((events) => postTrace(conn, events));
        setPageErrorSender((errors) => postPageErrors(conn, errors));
      }
      traceUi('board', 'connected', {}, { phone: onPhone });
      // What the daemon did not find shows in the empty board; the board works without knowing.
      getPreflight(conn).then(
        (preflight) => {
          if (!cancelled) useBoard.setState({ missingTools: preflight.missing });
        },
        (err: unknown) => console.error('could not read the preflight:', err),
      );

      // Global hotkeys are registered by Electron main; it reports the ones another app holds.
      const applyGlobal = async (s: Settings) => {
        const hotkeys = resolveHotkeys(s);
        const failed = await window.fd.setGlobalHotkeys(
          Object.fromEntries(
            GLOBAL_ACTIONS.map((a) => [
              a,
              // While the Assistant is off its key is not taken from other apps.
              a === 'assistant' && !assistantEnabled(s) ? '' : hotkeys[a],
            ]),
          ),
        );
        const unavailable = Array.isArray(failed)
          ? failed.filter((a): a is HotkeyAction => HotkeyAction.safeParse(a).success)
          : [];
        useBoard.setState({ unavailableHotkeys: unavailable });
      };
      void applyGlobal(settings);
      const layoutSaves = saveQueue();
      // Saves go one at a time, in order; the daemon's push of a save made elsewhere is shown too.
      const settings$ = settingsSync({
        initial: settings,
        put: (next) => putSettings(conn, next),
        show: (next) => {
          useBoard.setState({ settings: next });
          void applyGlobal(next);
        },
        shown: () => useBoard.getState().settings,
      });
      const saveSettings = (next: Settings) =>
        onPhone
          ? Promise.reject(new Error('Settings are changed at the PC.'))
          : settings$.save(next);
      const resume: Resume = {
        one: async (id, moved) => {
          let flight: FlightInfo;
          try {
            flight = await resumeFlight(conn, id, moved);
          } catch (err) {
            // The daemon keeps a record whose start failed, and drops one already gone (404).
            // Show what it has now, so the banner never offers a record that cannot resume.
            const resumable = await getResumable(conn).catch(() => null);
            if (resumable) useBoard.setState({ resumable });
            throw err;
          }
          useBoard.setState((s) => ({ resumable: s.resumable.filter((r) => r.id !== id) }));
          return flight;
        },
        dismiss: async () => {
          await dismissResumable(conn);
          useBoard.setState({ resumable: [] });
        },
        dismissOne: async (id) => {
          useBoard.setState({ resumable: await dismissOneResumable(conn, id) });
        },
      };
      const saveLayouts = (next: LayoutsState) => {
        useBoard.setState({ layouts: next });
        if (onPhone) return;
        layoutSaves(() => putLayouts(conn, next)).then(
          () => {
            if (useBoard.getState().layoutsUnsaved) useBoard.setState({ layoutsUnsaved: false });
          },
          (err: unknown) => {
            console.error('could not save layouts:', err);
            useBoard.setState({ layoutsUnsaved: true });
          },
        );
      };
      // Connected again after a loss: the daemon pushes most of the board by itself on every
      // connection, and this is the rest, which may have changed meanwhile.
      const catchUp = async () => {
        const [settings, resumable] = await Promise.all([getSettings(conn), getResumable(conn)]);
        if (cancelled) return;
        settings$.pushed(settings);
        useBoard.setState((s) => ({
          resumable,
          gitTicks: Object.fromEntries(s.flights.map((f) => [f.id, (s.gitTicks[f.id] ?? 0) + 1])),
        }));
        for (const id of Object.keys(useBoard.getState().missionLogs)) {
          // A mission forgotten meanwhile has no log.
          const entries = await launches.missionLog(id).catch(() => []);
          useBoard.setState((s) => ({
            missionLogs: { ...s.missionLogs, [id]: mergeLog(entries, s.missionLogs[id]) },
          }));
        }
      };
      const launches = launchApi(conn);
      client = new DaemonClient(
        openSocket(conn),
        // A burst of pushes (one per flight) is one store update, and one render (#421).
        latestOnce((flights: FlightInfo[]) => useBoard.setState((s) => flightsPushed(s, flights))),
        (flightId) =>
          useBoard.setState((s) => ({
            gitTicks: { ...s.gitTicks, [flightId]: (s.gitTicks[flightId] ?? 0) + 1 },
          })),
        // Closing the socket on the way out (a reconnect, a reload) is not a dropped connection.
        () => {
          if (cancelled) return;
          useBoard.setState({ disconnected: true });
          kept?.lost();
        },
        (pushed) => settings$.pushed(pushed),
        (resumeUnsaved) => useBoard.setState({ resumeUnsaved }),
        {
          onOpened: () => {
            kept?.opened();
            if (cancelled || !useBoard.getState().disconnected) return;
            useBoard.setState({ disconnected: false });
            traceUi('board', 'connected again');
            catchUp().catch((err: unknown) =>
              console.error('could not read what changed while disconnected:', err),
            );
          },
          onBoardNotes: (id, notes) =>
            useBoard.setState((s) => ({ boardNotes: { ...s.boardNotes, [id]: notes } })),
          onMissions: (missions) => useBoard.setState({ missions, missionsKnown: true }),
          onPermissions: (permissions) =>
            useBoard.setState((s) => ({
              permissions,
              expiredPermissions: [
                ...s.expiredPermissions,
                ...timedOutCards(s.permissions, permissions, Date.now(), PERMISSION_HOLD_MS),
              ].slice(-MAX_FLIGHT_CARDS),
            })),
          // Only a log already read is kept up to date; a mission view reads the whole log first.
          onMissionLog: (id, entry) =>
            useBoard.setState((s) =>
              s.missionLogs[id]
                ? { missionLogs: { ...s.missionLogs, [id]: appendLog(s.missionLogs[id], entry) } }
                : {},
            ),
          onQuestions: (questions) =>
            useBoard.setState((s) => ({
              questions,
              expiredQuestions: [
                ...s.expiredQuestions,
                ...timedOutCards(s.questions, questions, Date.now(), QUESTION_HOLD_MS),
              ].slice(-MAX_FLIGHT_CARDS),
            })),
          onUsage: (usage) => useBoard.setState({ usage }),
          onSignIn: (signIn) => useBoard.setState({ signIn }),
          onAssistantAsks: (assistantAsks) => useBoard.setState({ assistantAsks }),
          onAssistantLevel: (assistantLevel) => useBoard.setState({ assistantLevel }),
          onAssistantRepeat: (assistantRepeat) => useBoard.setState({ assistantRepeat }),
          onDaemonErrors: (daemonErrors) => useBoard.setState({ daemonErrors }),
          onRecording: (recording) => useBoard.setState({ recording }),
          // Only an error the daemon carried on from becomes a notice (see daemonError.ts).
          onError: (message, stray) =>
            useBoard.setState((s) => ({
              daemonError: withDaemonError(s.daemonError, message, stray),
            })),
        },
      );
      // A phone's page loads anew instead, below.
      if (!onPhone) {
        kept = keepConnected(() => client?.reopen(openSocket(conn)), window.fd.onPcAwake);
      }
      const actions = flightActions(conn);
      useBoard.setState({ repeatApi: actions.repeat });
      setState({
        kind: 'ready',
        client,
        saveLayouts,
        addFlight: (conversation) => addFlight(conn, conversation),
        launches,
        actions,
        resume,
        git: gitApi(conn),
        saveSettings,
      });
    })().catch((err: unknown) => {
      // It waits here until a later start (Retry) has a sender, then reaches daemon.log (#592).
      reportPageError('start', err);
      if (!cancelled) {
        setState({ kind: 'error', message: errorText(err) });
      }
    });
    return () => {
      cancelled = true;
      kept?.dispose();
      client?.close();
    };
  }, [attempt]);

  // A phone's browser drops the connection whenever the page is put away. It connects again by
  // itself when the page is back, since the notice with Reconnect is not on every screen.
  const disconnected = useBoard((s) => s.disconnected);
  useEffect(() => {
    if (!onPhone || !disconnected) return;
    const again = () => {
      if (document.visibilityState !== 'visible') return;
      setState({ kind: 'loading' });
      setAttempt((n) => n + 1);
    };
    const timer = setTimeout(again, 1500);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', again);
    };
  }, [disconnected]);

  if (state.kind === 'loading') return <p className="app-status">Starting FlightDirector...</p>;
  if (state.kind === 'error')
    return (
      <div className="app-status">
        <p>FlightDirector could not start: {state.message}</p>
        <button
          type="button"
          onClick={() => {
            setState({ kind: 'loading' });
            setAttempt((n) => n + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  return (
    <Board
      client={state.client}
      saveLayouts={state.saveLayouts}
      addFlight={state.addFlight}
      launches={state.launches}
      actions={state.actions}
      resume={state.resume}
      git={state.git}
      saveSettings={state.saveSettings}
      onReconnect={() => {
        setState({ kind: 'loading' });
        setAttempt((n) => n + 1);
      }}
    />
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
// A pop-out window loads the same page with #popout=<flightId>.
const popout = /^#popout=(.+)$/.exec(window.location.hash);
// A phone with no token of its own pairs first (docs/SPEC.md, Device access).
const unpaired = onPhone && phoneToken() === null;
// A render error shows what failed and Reload instead of a blank window, and goes to daemon.log
// with React's component stack (#463).
const renderFailed = (err: unknown, info: { componentStack?: string }) => {
  console.error(err);
  reportPageError('render', err, info.componentStack);
};
createRoot(root, { onCaughtError: renderFailed, onUncaughtError: renderFailed }).render(
  <ErrorBoundary>
    {unpaired ? (
      <PhonePair removed={window.location.hash === '#removed'} />
    ) : popout ? (
      <Popout flightId={decodeURIComponent(popout[1] as string)} />
    ) : (
      <App />
    )}
    <Tooltips />
  </ErrorBoundary>,
);
