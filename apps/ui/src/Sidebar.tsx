import type { FlightInfo, SidebarState } from '@fd/shared';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { AssistantMark } from './AssistantMark';
import {
  flightLabel,
  railOrder,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MIN,
  sidebarMax,
  sidebarWidth,
} from './layout';
import { STATUS_LABEL } from './StatusDot';
import { type ShownStatus, shownStatus } from './shownStatus';

export const SIDEBAR_DEFAULT: SidebarState = { width: SIDEBAR_DEFAULT_WIDTH, collapsed: false };

/**
 * The resize handle on the sidebar's right edge, as the side panel has on its left. `width` is the
 * width that shows now; `onDrag` follows a drag (null when it ends) and `onChange` saves a width.
 */
export function SidebarResize({
  width,
  dragging,
  onDrag,
  onChange,
}: {
  width: number;
  dragging: boolean;
  onDrag: (width: number | null) => void;
  onChange: (width: number) => void;
}) {
  const clamp = (w: number) => sidebarWidth(w, window.innerWidth);
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    let next = startWidth;
    const move = (ev: PointerEvent) => {
      next = clamp(startWidth + (ev.clientX - startX));
      onDrag(next);
    };
    // pointercancel too (the window lost the pointer mid-drag), or the listeners would stay and
    // the sidebar would keep following the mouse.
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      onDrag(null);
      onChange(next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable window splitter has no native element; an hr cannot take focus or keys
    <div
      className={`sidebar-resize ${dragging ? 'dragging' : ''}`}
      onPointerDown={startResize}
      role="separator"
      aria-orientation="vertical"
      aria-label="Flight list width"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={sidebarMax(window.innerWidth)}
      aria-valuenow={width}
      tabIndex={0}
      onKeyDown={(e) => {
        // The handle is on the sidebar's right edge, so Right widens it and Left narrows it.
        const step = e.shiftKey ? 80 : 20;
        const next =
          e.key === 'ArrowRight'
            ? width + step
            : e.key === 'ArrowLeft'
              ? width - step
              : e.key === 'Home'
                ? SIDEBAR_MIN
                : e.key === 'End'
                  ? sidebarMax(window.innerWidth)
                  : null;
        if (next === null) return;
        e.preventDefault();
        onChange(clamp(next));
      }}
    />
  );
}

/** How many cards wait on the user (permissions, questions, the Assistant's asks), as the rail says. */
export function permissionsWaiting(n: number): string {
  return n === 1 ? '1 card is waiting on you' : `${n} cards are waiting on you`;
}

/**
 * The collapsed sidebar's flights: one status dot each, those that need you first. Above them,
 * how many permission cards of flights in no mission wait in the flight list, which it opens.
 */
export function FlightRail({
  flights,
  onShow,
  permissions = 0,
  onShowWaiting,
  assistant,
}: {
  flights: readonly FlightInfo[];
  onShow: (flight: FlightInfo) => void;
  permissions?: number;
  onShowWaiting?: () => void;
  /**
   * The Assistant, when it runs: its dot is first on the rail, apart from the flights, and shows
   * red while it asks the user something. A click goes to its tile.
   */
  assistant?: { status: ShownStatus; asking: boolean; onShow: () => void } | undefined;
}) {
  return (
    <>
      {assistant && (
        <button
          type="button"
          className="rail-flight rail-assistant"
          aria-label={`Show the Assistant: ${assistant.asking ? 'asks you' : STATUS_LABEL[assistant.status]}`}
          title={`Assistant: ${assistant.asking ? 'asks you' : STATUS_LABEL[assistant.status]}`}
          onClick={assistant.onShow}
          // Like its row: not the Assistant's own to click (window control).
          data-assistant-protected
        >
          <span
            className={`status-dot status-${assistant.asking ? 'needs-you' : assistant.status}`}
            aria-hidden="true"
          />
          <AssistantMark title="Assistant" />
        </button>
      )}
      {permissions > 0 && (
        <button
          type="button"
          className="rail-permissions"
          aria-label={`${permissionsWaiting(permissions)}. Show them.`}
          title={`${permissionsWaiting(permissions)}. Show them, one at a time, in the middle of the board.`}
          onClick={onShowWaiting}
        >
          {permissions > 99 ? '99+' : permissions}
        </button>
      )}
      <FlightDots flights={flights} onShow={onShow} />
    </>
  );
}

function FlightDots({
  flights,
  onShow,
}: {
  flights: readonly FlightInfo[];
  onShow: (flight: FlightInfo) => void;
}) {
  return (
    <ul className="rail">
      {railOrder(flights).map((f) => {
        const label = `${flightLabel(f)}: ${STATUS_LABEL[shownStatus(f)]}`;
        return (
          <li key={f.id}>
            <button
              type="button"
              className="rail-flight"
              aria-label={`Show ${label}`}
              title={label}
              onClick={() => onShow(f)}
            >
              <span className={`status-dot status-${shownStatus(f)}`} aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
