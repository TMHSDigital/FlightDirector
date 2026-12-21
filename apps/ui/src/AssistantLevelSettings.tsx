import type { AssistantLogEntry } from '@fd/shared';
import { useState } from 'react';
import { AssistantLogView, type LogQuery } from './AssistantLogView';

/**
 * Settings, Assistant: its level (docs/SPEC.md, Assistant). Limited is the default. Full lets it
 * act as the user, so turning it on takes a confirm that spells out the risk and a tick before
 * its button works. Only the user changes the level, here: the Assistant has no tool for it. The
 * controls are marked as protected, which window control (docs/SPEC.md, Assistant) refuses.
 */
export function AssistantLevelSettings({
  level,
  onLevel,
  readLog,
  agentCards = false,
  onAgentCards,
}: {
  /** The level the daemon holds, which is what the Assistant goes by. */
  level: 'limited' | 'full';
  /** Set the level; `full` only ever from the confirm below. */
  onLevel: (level: 'limited' | 'full') => void;
  /** The newest lines of the Assistant log that match, oldest first. */
  readLog: (query?: LogQuery) => Promise<AssistantLogEntry[]>;
  /** Whether, in Full, it may answer cards one of a flight's agents asked for (#681). */
  agentCards?: boolean;
  onAgentCards?: (on: boolean) => void;
}) {
  const full = level === 'full';
  const [confirming, setConfirming] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const cancel = () => {
    setConfirming(false);
    setUnderstood(false);
  };
  return (
    <div className="assistant-level" data-assistant-protected>
      <h4>What it may do</h4>
      <label
        className="row"
        title="It asks you before anything past its limits, and cannot answer a permission, approve a plan, or change a setting."
      >
        <input
          type="radio"
          name="assistant-level"
          // The level the daemon holds: Limited stays checked while the warning is open (#669).
          checked={!full}
          onChange={() => {
            cancel();
            if (full) onLevel('limited');
          }}
          // Already checked while the warning is open, so a click there only closes it.
          onClick={() => {
            if (confirming) cancel();
          }}
        />
        Limited: it asks me first
      </label>
      <label
        className="row"
        title="It acts with your authority in the app. Read the warning before you turn it on."
      >
        <input
          type="radio"
          name="assistant-level"
          // Checked only once Full is on, never while its warning is still open (#669).
          checked={full}
          onChange={() => {
            if (!full) setConfirming(true);
          }}
        />
        Full: let the Assistant act as me
      </label>
      {full && (
        <p className="assistant-full-on" role="status">
          Full is on. The Assistant answers permission cards, approves plans, lands and abandons
          missions, closes flights, removes worktrees, and changes settings without asking you.
          Choose Limited to turn it off; that applies from its next action.
        </p>
      )}
      {confirming && (
        <div
          className="assistant-full-confirm"
          role="alertdialog"
          aria-label="Let the Assistant act as me"
        >
          <p>
            <strong>This is dangerous. Read it before you turn it on.</strong>
          </p>
          <p>
            In Full the Assistant acts with your authority in FlightDirector, in every repo the app
            can reach. It can allow any flight's permission prompt (so a flight can run any
            command), approve a mission's plan, land a mission on your branch, abandon a mission,
            close flights, remove worktrees, and change settings, all without asking you.
          </p>
          <p>
            Anything the Assistant reads can steer it: a README, an issue, a flight's output, a web
            page. Text written by someone else could talk it into approving or deleting something
            you would not. It stays on until you choose Limited, and each time FlightDirector starts
            it asks you once whether to keep it. Everything it does is in the Assistant log below.
          </p>
          <label className="row">
            <input
              type="checkbox"
              checked={understood}
              onChange={(e) => setUnderstood(e.target.checked)}
            />
            I understand, and I want the Assistant to act as me
          </label>
          <div className="row">
            <button
              type="button"
              disabled={!understood}
              title="Turn Full on. It stays on until you choose Limited."
              onClick={() => {
                cancel();
                onLevel('full');
              }}
            >
              Let the Assistant act as me
            </button>
            <button type="button" className="primary" onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {onAgentCards && (
        <>
          <label
            className="row"
            title="Off by default. Only in Full, only in a turn you started, and only for a card it listed in that turn. Every answer is in the Assistant log."
          >
            <input
              type="checkbox"
              checked={agentCards}
              onChange={(e) => onAgentCards(e.target.checked)}
              data-assistant-protected
            />
            In Full, let it answer cards from a flight's agents
          </label>
          <p className="muted">
            A flight's agents (a background agent, for example) can ask for a permission long after
            the flight's own turn, often because a project's hook wants a person to confirm the
            command. With this off, those cards are yours alone, in Full too. With it on, the
            Assistant answers one when you tell it to, after showing it to you.
          </p>
        </>
      )}
      <AssistantLogView readLog={readLog} />
    </div>
  );
}
