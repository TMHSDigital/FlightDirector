import type { GitPanelState } from '@fd/shared';
import {
  type CSSProperties,
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useState,
} from 'react';
import { FilesPanel, type OpenFile } from './FilesPanel';
import { type GitApi, GitPanel, type OpenDiff } from './GitPanel';
import { flightLabel, SIDE_PANEL_MIN, sidePanelMax, sidePanelWidth } from './layout';
import { onPhone } from './phone';
import { StatusDot } from './StatusDot';
import { shownStatus } from './shownStatus';
import { useBoard } from './store';

export const SIDE_PANEL_DEFAULT: GitPanelState = { open: true, width: 360, view: 'git' };

function maxWidth(): number {
  return sidePanelMax(window.innerWidth);
}

function clampWidth(w: number): number {
  return sidePanelWidth(w, window.innerWidth);
}

/** The window's width, kept current, so a panel sized for a wider window is fitted to this one. */
export function useWindowWidth(): number {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

/**
 * The right panel: a Files | Git switch over a flight's folder tree or git panel, with a resize
 * handle on its left edge. It follows the focused flight unless pinned to one (#261); its header
 * names the flight with its color, status, and branch, and picking another there pins to it.
 */
export const SidePanel = memo(function SidePanel({
  state,
  onChange,
  flightId,
  git,
  onOpenDiff,
  onOpenFile,
  pinned,
  onPin,
  onReview,
}: {
  state: GitPanelState;
  onChange: (next: GitPanelState) => void;
  flightId: string | null;
  /** Whether the panel stays on `flightId` while another flight is focused. */
  pinned: boolean;
  /** Pin the panel to a flight, or with null follow the focused flight again. */
  onPin: (flightId: string | null) => void;
  onReview: (flightId: string, which: 'changes' | 'branch') => void;
  git: GitApi;
  onOpenDiff: OpenDiff;
  onOpenFile: OpenFile;
}) {
  // Only what it shows, so a push that changes another flight's status does not draw it again
  // (#294): its own flight, and each flight's id and name for the picker, as one string.
  const flight = useBoard((s) => s.flights.find((f) => f.id === flightId) ?? null);
  const choices = useBoard((s) =>
    JSON.stringify(
      s.flights.map((f) => [
        f.id,
        `${flightLabel(f)}${f.worktree ? ` (${f.worktree.branch})` : ''}`,
      ]),
    ),
  );
  const flights = JSON.parse(choices) as [id: string, label: string][];
  const view = state.view ?? 'git';
  // The saved width may come from a wider window; what is shown, dragged from, and stepped from is
  // the width that fits this one. The saved width itself changes only when the user resizes.
  const fitted = sidePanelWidth(state.width, useWindowWidth());

  // Drag the left edge to resize; the width is saved when the drag ends.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = fitted;
    let width = startWidth;
    const move = (ev: PointerEvent) => {
      width = clampWidth(startWidth + (startX - ev.clientX));
      setDragWidth(width);
    };
    // pointercancel too (the window lost the pointer mid-drag), or the listeners would stay and
    // the panel would keep following the mouse.
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDragWidth(null);
      onChange({ ...state, width });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  return (
    <aside
      className="git-panel"
      // On a phone it is a screen of its own, as wide as the phone.
      style={onPhone ? undefined : { width: dragWidth ?? fitted }}
      aria-label={view === 'files' ? 'Files' : 'Git'}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable window splitter has no native element; an hr cannot take focus or keys */}
      <div
        className={`git-resize ${dragWidth !== null ? 'dragging' : ''}`}
        onPointerDown={startResize}
        role="separator"
        aria-orientation="vertical"
        aria-label="Side panel width"
        aria-valuemin={SIDE_PANEL_MIN}
        aria-valuemax={maxWidth()}
        aria-valuenow={dragWidth ?? fitted}
        tabIndex={0}
        onKeyDown={(e) => {
          // The handle is on the panel's left edge, so Left widens the panel and Right narrows it.
          const step = e.shiftKey ? 80 : 20;
          const next =
            e.key === 'ArrowLeft'
              ? fitted + step
              : e.key === 'ArrowRight'
                ? fitted - step
                : e.key === 'Home'
                  ? SIDE_PANEL_MIN
                  : e.key === 'End'
                    ? maxWidth()
                    : null;
          if (next === null) return;
          e.preventDefault();
          onChange({ ...state, width: clampWidth(next) });
        }}
      />
      <div className="git-head">
        <div className="panel-tabs" role="tablist" aria-label="Panel view">
          {(['files', 'git'] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              title={
                v === 'files'
                  ? "The focused flight's folder as a tree, with a simple editor"
                  : "The focused flight's branch, changes, and commits"
              }
              className={view === v ? 'on' : ''}
              onClick={() => onChange({ ...state, view: v })}
            >
              {v === 'files' ? 'Files' : 'Git'}
            </button>
          ))}
        </div>
      </div>
      {flights.length > 0 && (
        <div
          className={`panel-flight ${pinned ? 'pinned' : ''}`}
          style={flight ? ({ '--accent': flight.color } as CSSProperties) : undefined}
        >
          {flight && <StatusDot status={shownStatus(flight)} />}
          <select
            aria-label="Flight the panel shows"
            title="Whose files and git the panel shows. Picking a flight pins the panel to it."
            value={flight?.id ?? ''}
            onChange={(e) => onPin(e.target.value || null)}
          >
            {!flight && <option value="">Focus a flight, or pick one</option>}
            {flights.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
          {flight && (
            <button
              type="button"
              className="small panel-pin"
              aria-pressed={pinned}
              title={
                pinned
                  ? 'Pinned: the panel stays on this flight. Click to follow the focused flight again.'
                  : 'Pin the panel to this flight, so it stays while you work in another'
              }
              onClick={() => onPin(pinned ? null : flight.id)}
            >
              {pinned ? 'Pinned' : 'Pin'}
            </button>
          )}
        </div>
      )}
      <div className="git-body">
        {view === 'files' ? (
          <FilesPanel flightId={flightId} git={git} onOpenFile={onOpenFile} />
        ) : (
          // Keyed by flight, so another flight's repo never shows while this one's loads.
          <GitPanel
            key={flightId}
            flightId={flightId}
            git={git}
            onOpenDiff={onOpenDiff}
            onReview={onReview}
          />
        )}
      </div>
    </aside>
  );
});
