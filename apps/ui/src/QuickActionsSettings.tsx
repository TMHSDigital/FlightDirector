import {
  ASSISTANT_QUICK_ACTIONS,
  errorText,
  MAX_QUICK_ACTION_NAME,
  MAX_QUICK_ACTION_PROMPT,
  MAX_QUICK_ACTIONS,
  QUICK_ACTION_GROUPS,
  type QuickAction,
  type QuickActionGroup,
  type Settings,
} from '@fd/shared';
import { useState } from 'react';

type Own = { name: string; prompt: string; group?: QuickActionGroup | undefined };

/**
 * The user's quick actions with one added or changed (`index` null adds), or why not: a name and
 * a prompt are both needed, and two cannot share a name (the name is what tells them apart).
 */
export function withQuickAction(
  own: readonly Own[],
  next: Own,
  index: number | null,
): Own[] | string {
  const name = next.name.trim();
  const prompt = next.prompt.trim();
  if (!name || !prompt) return 'A quick action needs a name and a prompt.';
  const taken = [...own.filter((_, i) => i !== index), ...ASSISTANT_QUICK_ACTIONS].some(
    (a) => a.name.toLowerCase() === name.toLowerCase(),
  );
  if (taken) return `There is already a quick action named ${name}.`;
  const made = {
    name,
    prompt,
    ...(next.group && next.group !== 'Yours' ? { group: next.group } : {}),
  };
  return index === null ? [...own, made] : own.map((a, i) => (i === index ? made : a));
}

/**
 * Settings, Assistant: the quick actions its tile offers (docs/SPEC.md, Assistant): the user's
 * own, and which of the built-in ones show.
 */
export function QuickActionsSettings({
  settings,
  onSaveSettings,
}: {
  settings: Settings;
  onSaveSettings: (settings: Settings) => Promise<void> | void;
}) {
  const own = settings.assistant?.quickActions ?? [];
  const hidden = new Set(settings.assistant?.hiddenQuickActions ?? []);
  const [editing, setEditing] = useState<{
    index: number | null;
    name: string;
    prompt: string;
    group?: QuickActionGroup | undefined;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = (change: { quickActions?: Own[]; hiddenQuickActions?: string[] }) => {
    const assistant = { ...settings.assistant, ...change };
    // Empty lists are left out, as the schema wants.
    if (!assistant.quickActions?.length) delete assistant.quickActions;
    if (!assistant.hiddenQuickActions?.length) delete assistant.hiddenQuickActions;
    const { assistant: _old, ...rest } = settings;
    const next = Object.keys(assistant).length ? { ...rest, assistant } : rest;
    void Promise.resolve(onSaveSettings(next)).catch((err: unknown) => setError(errorText(err)));
  };

  const saveEditing = () => {
    if (!editing) return;
    const made = withQuickAction(own, editing, editing.index);
    if (typeof made === 'string') {
      setError(made);
      return;
    }
    setError(null);
    setEditing(null);
    save({ quickActions: made });
  };

  const toggleBuiltIn = (action: Required<QuickAction>, show: boolean) => {
    const next = new Set(hidden);
    if (show) next.delete(action.id);
    else next.add(action.id);
    save({ hiddenQuickActions: [...next] });
  };

  return (
    <div className="mission-templates-settings">
      <h4>Quick actions</h4>
      <p className="muted">
        A pick from its group in the Assistant's tile types the prompt to it, and Repeat... runs one
        every few minutes. End a prompt with ... to finish it yourself before it is sent.{' '}
        {'{flight}'} is the flight you were last in and {'{repo}'} its folder (a repeat asks for the
        repo).
      </p>
      <ul className="template-list">
        {own.map((a, index) => (
          <li key={a.name}>
            <span className="template-name">{a.name}</span>
            <span className="template-goal" title={a.prompt}>
              {a.prompt}
            </span>
            <button
              type="button"
              title={`Change ${a.name}`}
              onClick={() => {
                setError(null);
                setEditing({ index, name: a.name, prompt: a.prompt, group: a.group });
              }}
            >
              Edit
            </button>
            <button
              type="button"
              title={`Delete the quick action ${a.name}`}
              onClick={() => save({ quickActions: own.filter((_, i) => i !== index) })}
            >
              Delete
            </button>
          </li>
        ))}
        {ASSISTANT_QUICK_ACTIONS.map((a) => (
          <li key={a.id}>
            <label className="template-builtin" title={a.prompt}>
              <input
                type="checkbox"
                checked={!hidden.has(a.id)}
                onChange={(e) => toggleBuiltIn(a, e.target.checked)}
              />
              <span className="template-name">{a.name}</span>
            </label>
            <span className="muted">{a.group}</span>
            <span className="template-goal" title={a.prompt}>
              {a.prompt}
            </span>
            <span className="muted">built in</span>
          </li>
        ))}
      </ul>
      {editing ? (
        <div className="template-editor">
          <input
            value={editing.name}
            maxLength={MAX_QUICK_ACTION_NAME}
            aria-label="Quick action name"
            placeholder="Name on the button, for example Standup notes"
            // biome-ignore lint/a11y/noAutofocus: opened on request, ready to type
            autoFocus
            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
          />
          <textarea
            rows={4}
            value={editing.prompt}
            maxLength={MAX_QUICK_ACTION_PROMPT}
            aria-label="Quick action prompt"
            placeholder="What is typed to the Assistant"
            onChange={(e) => setEditing({ ...editing, prompt: e.target.value })}
          />
          <label className="row">
            <span>Group</span>
            <select
              aria-label="Quick action group"
              value={editing.group ?? 'Yours'}
              onChange={(e) =>
                setEditing({ ...editing, group: e.target.value as QuickActionGroup })
              }
            >
              {QUICK_ACTION_GROUPS.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </label>
          <div className="row">
            <button type="button" className="primary" onClick={saveEditing}>
              Save quick action
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={own.length >= MAX_QUICK_ACTIONS}
          title="Add a prompt for the Assistant: one click sends it to the Assistant"
          onClick={() => {
            setError(null);
            setEditing({ index: null, name: '', prompt: '' });
          }}
        >
          Add quick action
        </button>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
