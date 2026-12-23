// The board's links to Electron main and the keyboard: pop-outs, update status, Houston, jumps
// from toasts and the next-flight hotkey, and the in-app hotkeys.
import {
  bindingFromEvent,
  type FlightInfo,
  GLOBAL_ACTIONS,
  HotkeyAction,
  resolveHotkeys,
  UpdateStatus,
} from '@fd/shared';
import type { DockviewApi } from 'dockview-react';
import { useEffect, useRef, useState } from 'react';
import { announcement, houstonState, nextFlight } from './attention';
import { FLIGHT } from './dock';
import { flightRowKey } from './flightList';
import { hotkeyStandsDown } from './hotkeyScope';
import { revealFlight } from './reveal';
import { useBoard } from './store';

/**
 * Which flights are in pop-out windows: asked once (a reload must not miss open ones), then pushed
 * by Electron main whenever one opens or closes.
 */
export function usePopoutSync(): void {
  useEffect(() => {
    const set = (ids: unknown) => {
      if (Array.isArray(ids)) {
        useBoard.setState({ poppedOut: ids.filter((id): id is string => typeof id === 'string') });
      }
    };
    void window.fd.getPopouts().then(set);
    return window.fd.onPopouts(set);
  }, []);
}

/** Whether Electron main has hidden the board window (closed to the tray). */
export function useBoardHidden(): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => window.fd.onBoardHidden((value) => setHidden(value === true)), []);
  return hidden;
}

/** Version and updates from Electron main: asked once, then pushed on every check. */
export function useUpdateStatusSync(): void {
  useEffect(() => {
    const set = (raw: unknown) => {
      const parsed = UpdateStatus.safeParse(raw);
      if (parsed.success) useBoard.setState({ update: parsed.data });
    };
    void window.fd.getUpdateStatus().then(set);
    return window.fd.onUpdateStatus(set);
  }, []);
}

/** Tell Electron main how many file tabs have unsaved edits, so Quit and Update can ask. */
export function useUnsavedSync(): void {
  const count = useBoard((s) => s.unsavedFiles.length);
  useEffect(() => {
    window.fd.setUnsaved(count);
  }, [count]);
}

/**
 * Houston: tell Electron main which flights need the user, which crashed and which finished and
 * are not yet seen, and which missions have news (a plan to approve, a landing), whenever those
 * change. Muted flights are left out of the flight lists. Returns what the board's live region
 * says for flights that newly need the user (#441): toasts wait until the window is not focused,
 * and a screen reader in it hears nothing of the red dots.
 */
export function useHoustonSync(flights: FlightInfo[]): string {
  const sent = useRef('');
  const heard = useRef({ blocked: new Set<string>(), done: new Set<string>() });
  const [said, setSaid] = useState('');
  const toastDone = useBoard((s) => s.settings.toastOnDone === true);
  const toastPrFail = useBoard((s) => s.settings.toastOnPrFail === true);
  const missions = useBoard((s) => s.missions);
  const signIn = useBoard((s) => s.signIn);
  const asks = useBoard((s) => s.assistantAsks);
  const cards = useBoard((s) => s.permissions);
  const usage = useBoard((s) => s.usage);
  // A sign-in, and a permission card, come close to their end with time alone: looked at again
  // each minute.
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinute((m) => m + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: minute only makes it look again
  useEffect(() => {
    const state = houstonState(
      flights,
      toastDone,
      missions,
      Date.now(),
      signIn,
      asks,
      cards,
      usage,
      toastPrFail,
    );
    const key = JSON.stringify(state);
    if (key === sent.current) return;
    sent.current = key;
    window.fd.setHouston(state);
    const text = announcement(heard.current, state);
    heard.current = {
      blocked: new Set(state.blocked.map((f) => f.id)),
      done: new Set(state.done.map((f) => f.id)),
    };
    if (text) setSaid(text);
  }, [flights, toastDone, missions, signIn, asks, cards, usage, toastPrFail, minute]);
  return said;
}

/**
 * A connected app asked to show a flight (#691): its row comes into view and lights up for a
 * moment. The flight is not opened, which would mark it as seen, and nothing has the keyboard, so
 * a key meant for another app goes nowhere.
 */
export function pointOutFlight(flightId: unknown): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  if (typeof flightId !== 'string') return;
  const row = document.querySelector(`[data-row="${CSS.escape(flightRowKey(flightId))}"]`);
  row?.scrollIntoView({ block: 'nearest' });
  const lit = { outline: '2px solid currentColor', outlineOffset: '-2px' };
  row?.animate([lit, lit, { ...lit, outlineColor: 'transparent' }], 2500);
}

/**
 * Jumps that come from Electron main: a clicked Houston toast focuses its flight, and the
 * next-flight hotkey (global) goes to the next flight that wants the user.
 */
export function useFlightJumps(
  api: DockviewApi | null,
  /** Leaves the list view, so the tile jumped to is in sight (#497). */
  showTiles: () => void,
): void {
  useEffect(() => {
    if (!api) return;
    const offToast = window.fd.onFocusFlight((flightId) => {
      const flight = useBoard.getState().flights.find((f) => f.id === flightId);
      if (!flight) return;
      showTiles();
      revealFlight(api, flight);
    });
    const offPoint = window.fd.onPointOutFlight(pointOutFlight);
    const offNext = window.fd.onNextFlight(() => {
      const focused = api.activePanel?.api.component === FLIGHT ? api.activePanel.id : null;
      const next = nextFlight(useBoard.getState().flights, focused);
      if (!next) return;
      showTiles();
      revealFlight(api, next);
    });
    return () => {
      offToast();
      offPoint();
      offNext();
    };
  }, [api, showTiles]);
}

/**
 * In-app hotkeys (the user's bindings), caught before the focused terminal sees the keys. The
 * global ones (next flight, show/hide) are registered by Electron main instead. The listener is
 * registered once and always runs the latest actions. While a modal dialog is open, the ones that
 * would act on the board behind it stand down (hotkeyStandsDown).
 */
export function useInAppHotkeys(
  actions: Partial<Record<HotkeyAction, () => void>>,
  modalOpen: boolean,
): void {
  const latest = useRef(actions);
  latest.current = actions;
  const modal = useRef(modalOpen);
  modal.current = modalOpen;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { recordingHotkey, settings } = useBoard.getState();
      if (recordingHotkey) return;
      const binding = bindingFromEvent(e);
      if (!binding) return;
      const hotkeys = resolveHotkeys(settings);
      const action = HotkeyAction.options.find(
        (a) => hotkeys[a] === binding && !GLOBAL_ACTIONS.includes(a),
      );
      // F1 in the file editor is Monaco's command palette, not the guide.
      if (action === 'help' && e.target instanceof Element && e.target.closest('.monaco-editor')) {
        return;
      }
      const run = action && latest.current[action];
      if (!run || hotkeyStandsDown(action, modal.current)) return;
      e.preventDefault();
      e.stopPropagation();
      run();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}
