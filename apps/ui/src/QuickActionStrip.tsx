import {
  errorText,
  type FlightInfo,
  QUICK_ACTION_GROUPS,
  type QuickAction,
  type QuickActionGroup,
  quickActionByKey,
  quickActions,
  REPEAT_MINUTES,
  repeatRefusal,
} from '@fd/shared';
import { useState } from 'react';
import { Menu, useMenu } from './Menu';
import { useBoard } from './store';
import { useNow } from './time';

/** How often a repeat may run, as the form offers it; Custom takes any number in range. */
const EVERY = [10, 15, 30, 60, 120, 240] as const;

/** A quick action's key: a built-in id, or the name of one of the user's own. */
const keyOf = (a: QuickAction) => a.id ?? a.name;
const groupOf = (a: QuickAction): QuickActionGroup => a.group ?? 'Yours';

/** The folders a repeat may run in: those of the user's flights (and the repos of their worktrees). */
export function repeatFolders(flights: readonly FlightInfo[]): string[] {
  const out: string[] = [];
  for (const f of flights) {
    if (f.role === 'assistant' || f.signIn) continue;
    const folder = f.worktree?.repo ?? f.cwd;
    if (!out.some((o) => o.toLowerCase() === folder.toLowerCase())) out.push(folder);
  }
  return out;
}

/** One group's button and the menu of its actions. */
function GroupMenu({
  group,
  actions,
  disabled,
  onRun,
}: {
  group: QuickActionGroup;
  actions: QuickAction[];
  disabled: boolean;
  onRun: (action: QuickAction) => void;
}) {
  const menu = useMenu();
  return (
    <>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={menu.anchor !== null}
        disabled={disabled}
        title={actions.map((a) => a.name).join(', ')}
        onClick={(e) => menu.toggle(e.currentTarget)}
      >
        {group}
      </button>
      {menu.anchor && (
        <Menu
          anchor={menu.anchor}
          label={`Quick actions: ${group}`}
          protect
          groups={[actions.map((a) => ({ id: keyOf(a), label: a.name, title: a.prompt }))]}
          onPick={(key) => {
            menu.close();
            const action = actions.find((a) => keyOf(a) === key);
            if (action) onRun(action);
          }}
          onClose={menu.close}
        />
      )}
    </>
  );
}

/** Set a quick action to repeat: which, how often, and the repo when it needs one. */
function RepeatForm({ onClose }: { onClose: () => void }) {
  const settings = useBoard((s) => s.settings);
  const flights = useBoard((s) => s.flights);
  const api = useBoard((s) => s.repeatApi);
  const folders = repeatFolders(flights);
  // Every action that can repeat; one with {repo} needs a folder, picked below.
  const offered = quickActions(settings).filter((a) => repeatRefusal(a, 'C:\\') === null);
  const [key, setKey] = useState(() =>
    offered.some((a) => a.id === 'whats-next') ? 'whats-next' : offered[0] ? keyOf(offered[0]) : '',
  );
  const [every, setEvery] = useState<string>('15');
  const [custom, setCustom] = useState('');
  const [repo, setRepo] = useState(folders[0] ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const action = quickActionByKey(settings, key);
  const needsRepo = action ? /\{repo\}/.test(action.prompt) : false;
  const minutes = every === 'custom' ? Number(custom) : Number(every);
  const valid =
    action !== null &&
    Number.isInteger(minutes) &&
    minutes >= REPEAT_MINUTES.min &&
    minutes <= REPEAT_MINUTES.max &&
    (!needsRepo || repo !== '');
  const start = async () => {
    if (!api || !action || !valid) return;
    setBusy(true);
    setError(null);
    try {
      await api.set({ action: key, minutes, ...(needsRepo ? { repo } : {}) });
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="repeat-form">
      <select
        className="small"
        aria-label="Quick action to repeat"
        value={key}
        onChange={(e) => setKey(e.target.value)}
      >
        {offered.map((a) => (
          <option key={keyOf(a)} value={keyOf(a)}>
            {a.name}
          </option>
        ))}
      </select>
      <select
        className="small"
        aria-label="Every"
        value={every}
        onChange={(e) => setEvery(e.target.value)}
      >
        {EVERY.map((m) => (
          <option key={m} value={String(m)}>
            every {m < 60 ? `${m} min` : `${m / 60} h`}
          </option>
        ))}
        <option value="custom">custom</option>
      </select>
      {every === 'custom' && (
        <input
          className="small"
          aria-label="Minutes"
          type="number"
          min={REPEAT_MINUTES.min}
          max={REPEAT_MINUTES.max}
          placeholder={`${REPEAT_MINUTES.min} to ${REPEAT_MINUTES.max} min`}
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
        />
      )}
      {needsRepo &&
        (folders.length > 0 ? (
          <select
            className="small"
            aria-label="Repo"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
          >
            {folders.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        ) : (
          <span className="muted">Start a flight in the repo first.</span>
        ))}
      <button
        type="button"
        className="primary small"
        disabled={!valid || busy}
        title="It types this to the Assistant on its time, when the Assistant is free and, for a check, only when something changed. Its turns run at Limited."
        onClick={() => void start()}
      >
        Start repeating
      </button>
      <button type="button" className="quiet small" onClick={onClose}>
        Cancel
      </button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * The Assistant's quick actions (docs/SPEC.md, Assistant): one button per group, each opening a
 * menu of its actions, and Repeat... to set one to repeat. Above its terminal, in the list view,
 * and on a phone; inside the Assistant's protected area wherever it is shown.
 */
export function QuickActionStrip({
  onRun,
  disabled = false,
}: {
  onRun: (action: QuickAction) => void;
  disabled?: boolean;
}) {
  const settings = useBoard((s) => s.settings);
  const [repeating, setRepeating] = useState(false);
  const all = quickActions(settings);
  if (all.length === 0) return null;
  const groups = QUICK_ACTION_GROUPS.map((g) => [g, all.filter((a) => groupOf(a) === g)] as const);
  return (
    <>
      <div className="quick-actions" role="toolbar" aria-label="Quick actions for the Assistant">
        {groups.map(
          ([group, actions]) =>
            actions.length > 0 && (
              <GroupMenu
                key={group}
                group={group}
                actions={actions}
                disabled={disabled}
                onRun={onRun}
              />
            ),
        )}
        <button
          type="button"
          className="small repeat-open"
          aria-expanded={repeating}
          title="Run one quick action every few minutes, on its own"
          onClick={() => setRepeating((r) => !r)}
        >
          Repeat...
        </button>
      </div>
      {repeating && <RepeatForm onClose={() => setRepeating(false)} />}
    </>
  );
}

/** "in 6 min", "in 2 h", or "now". */
function inTime(at: number, now: number): string {
  const min = Math.max(0, Math.round((at - now) / 60_000));
  if (min === 0) return 'now';
  return min < 120 ? `in ${min} min` : `in ${Math.round(min / 60)} h`;
}

/**
 * What repeats, how often, and when next (or why it waits), with Stop and Resume. Shown on the
 * Assistant's panel, in the list view, and on a phone; nothing while nothing repeats.
 */
export function RepeatLine() {
  const state = useBoard((s) => s.assistantRepeat);
  const settings = useBoard((s) => s.settings);
  const api = useBoard((s) => s.repeatApi);
  const now = useNow(30_000);
  const [error, setError] = useState<string | null>(null);
  const repeat = state.repeat;
  if (!repeat) return null;
  const name = quickActionByKey(settings, repeat.action)?.name ?? repeat.action;
  const run = (act: (() => Promise<unknown>) | undefined) => {
    if (!act) return;
    setError(null);
    act().catch((err: unknown) => setError(errorText(err)));
  };
  return (
    <div className={`repeat-line${state.paused ? ' paused' : ''}`}>
      <span className="repeat-text" title={repeat.repo}>
        Repeats "{name}" every {repeat.minutes} min
        {state.paused
          ? ` · Paused: ${state.paused}`
          : state.nextAt !== null
            ? ` · next ${inTime(state.nextAt, now)}`
            : ''}
      </span>
      {state.paused && (
        <button
          type="button"
          className="small"
          title="Let it run again"
          onClick={() => run(api?.resume)}
        >
          Resume
        </button>
      )}
      <button
        type="button"
        className="small"
        title="Stop repeating it"
        onClick={() => run(api?.stop)}
      >
        Stop
      </button>
      {error && <span className="error">{error}</span>}
    </div>
  );
}
