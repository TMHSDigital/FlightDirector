// The Assistant on the board (docs/SPEC.md, Assistant): its row, its panel in the list view and on
// a phone's first screen, its dot on the rail, its hotkey, its quick actions, and its level (#424).
import {
  assistantEnabled,
  type FlightInfo,
  fillQuickAction,
  type PermissionCard,
  type QuickAction,
} from '@fd/shared';
import type { DockviewApi } from 'dockview-react';
import { type RefObject, useEffect, useRef } from 'react';
import type { AssistantInList } from './AssistantListPanel';
import { assistantBusy, assistantOf, assistantRowState } from './assistant';
import type { DaemonClient } from './client';
import type { FlightActions } from './daemon';
import { flightLabel } from './layout';
import { onPhone } from './phone';
import { popOut, revealFlight } from './reveal';
import { useBoard } from './store';

/**
 * Everything the board shows and does for the Assistant, built once per render. The object itself
 * is what the sidebar row, the list view's panel, and a phone's first screen are given.
 */
export interface AssistantBoard extends AssistantInList {
  /** It is turned on in Settings. */
  on: boolean;
  /** Its dot on the rail, while it runs. */
  rail: { status: FlightInfo['status']; asking: boolean; onShow: () => void } | undefined;
  /** The permission cards the user's own flights wait on (its own are in `cards`). */
  flightCards: PermissionCard[];
  /** Its tile in a window of its own; absent while it is in one (onPopOut is also absent on a phone). */
  popOut: (() => void) | undefined;
  /** Its row, its hotkey, and the palette: go to its tile, starting it first if need be. */
  goTo: () => void;
  setLevel: (level: 'limited' | 'full') => void;
  runQuickAction: (action: QuickAction) => void;
}

export function useAssistantBoard({
  api,
  client,
  actions,
  lastFlight,
  leaveList,
  onError,
  failed,
}: {
  api: DockviewApi | null;
  client: DaemonClient;
  actions: FlightActions;
  /** The flight the user was last in, for a quick action's {flight} and {repo}. */
  lastFlight: RefObject<string | null>;
  /** Leave the list view, so its tile shows. */
  leaveList: () => void;
  /** Say what went wrong at the foot of the flight list. */
  onError: (text: string) => void;
  /** The same, for an error: "Could not <what>: <the error>". */
  failed: (what: string) => (err: unknown) => void;
}): AssistantBoard {
  const everyFlight = useBoard((s) => s.flights);
  const assistant = assistantOf(everyFlight);
  const assistantOn = useBoard((s) => assistantEnabled(s.settings));
  // The level the daemon holds, never the one in the settings.
  const assistantFull = useBoard((s) => s.assistantLevel.level === 'full');
  const signedOut = useBoard((s) => s.signIn.known && !s.signIn.loggedIn);
  const poppedOut = useBoard((s) => s.poppedOut);
  const permissions = useBoard((s) => s.permissions);
  const assistantAsks = useBoard((s) => s.assistantAsks);
  // The api when a start resolves, not when it was asked for.
  const latestApi = useRef(api);
  latestApi.current = api;

  // Its row, its hotkey, and the palette all go to its tile, starting it first when it has exited
  // or not started yet.
  const startAssistant = () => {
    actions.startAssistant().then((flight) => {
      leaveList();
      revealFlight(latestApi.current, flight);
    }, failed('start the Assistant'));
  };
  const goToAssistant = () => {
    const state = useBoard.getState();
    if (!assistantEnabled(state.settings)) return;
    const flight = assistantOf(state.flights);
    if (flight && !flight.exit) {
      leaveList();
      revealFlight(api, flight);
    } else if (!flight && state.signIn.known && !state.signIn.loggedIn) state.openSignIn();
    else startAssistant();
  };
  const setAssistantLevel = (level: 'limited' | 'full') => {
    actions.setAssistantLevel(level).catch(failed("change the Assistant's level"));
  };
  const latestAssistant = useRef(goToAssistant);
  latestAssistant.current = goToAssistant;
  // Its hotkey is global: Electron main shows the window and tells the page.
  useEffect(() => window.fd.onAssistant(() => latestAssistant.current()), []);
  // A quick action (docs/SPEC.md, Assistant): its prompt is typed to the Assistant, and sent
  // unless it ends with "..." for the user to finish.
  /** A quick action's prompt, with the flight the user was last in for {flight} and {repo}. */
  const fillQuick = (action: QuickAction) => {
    const last = useBoard.getState().flights.find((f) => f.id === lastFlight.current && !f.exit);
    return fillQuickAction(action.prompt, {
      flight: last ? flightLabel(last) : undefined,
      repo: last ? (last.worktree?.repo ?? last.cwd) : undefined,
    });
  };
  const runQuickAction = (action: QuickAction) => {
    const state = useBoard.getState();
    const helper = assistantOf(state.flights);
    if (!helper || helper.exit) {
      onError('Start the Assistant first: its row is at the top of the flight list.');
      return;
    }
    const filled = fillQuick(action);
    if (!filled) {
      onError(`"${action.name}" works from a flight: click one of your flights first.`);
      return;
    }
    leaveList();
    revealFlight(api, helper);
    if (!filled.send) {
      // Typed, not sent: one line, with nothing in it that could act as a key.
      // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
      client.input(helper.id, filled.text.replace(/[\u0000-\u001f\u007f]+/g, ' '));
      return;
    }
    actions.prompt([helper.id], filled.text).then((result) => {
      const why = assistantBusy(result);
      if (why) onError(why);
    }, failed('reach the Assistant'));
  };
  const assistantState = assistantRowState({ enabled: assistantOn, flight: assistant, signedOut });
  // What it does now, or its whole session (#694).
  const stopAssistant = () => {
    actions.interruptAssistant().catch(failed('stop the Assistant'));
  };
  const endAssistant = () => {
    if (!assistant) return;
    actions.stop(assistant.id).catch(failed("end the Assistant's session"));
  };
  // Its tile in a window of its own, like any flight's; not offered while it is in one.
  const popOutAssistant =
    assistant && !assistant.exit && !poppedOut.includes(assistant.id)
      ? () => popOut(api, assistant)
      : undefined;
  const latestQuick = useRef(runQuickAction);
  latestQuick.current = runQuickAction;
  useEffect(() => {
    useBoard.setState({ runQuickAction: (action) => latestQuick.current(action) });
  }, []);
  const assistantCards = assistant ? permissions.filter((c) => c.flightId === assistant.id) : [];
  const flightCards = assistant
    ? permissions.filter((c) => c.flightId !== assistant.id)
    : permissions;

  return {
    state: assistantState,
    flight: assistant,
    asks: assistantAsks,
    cards: assistantCards,
    full: assistantFull,
    onShow: goToAssistant,
    onStart: startAssistant,
    onStop: stopAssistant,
    onEnd: endAssistant,
    onPopOut: onPhone ? undefined : popOutAssistant,
    onSignIn: () => useBoard.getState().openSignIn(),
    onAsk: async (text) => {
      const helper = assistantOf(useBoard.getState().flights);
      if (!helper || helper.exit) return 'The Assistant is not running.';
      return assistantBusy(await actions.prompt([helper.id], text));
    },
    fill: fillQuick,
    onAnswerAsk: actions.answerAssistantAsk,
    onAnswerCard: actions.answerFlightPermission,
    on: assistantOn,
    rail:
      assistantOn && assistant && !assistant.exit
        ? { status: assistant.status, asking: assistantAsks.length > 0, onShow: goToAssistant }
        : undefined,
    flightCards,
    popOut: popOutAssistant,
    goTo: goToAssistant,
    setLevel: setAssistantLevel,
    runQuickAction,
  };
}
