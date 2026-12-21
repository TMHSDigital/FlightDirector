import {
  errorText,
  FlightRule,
  MAX_FLIGHT_RULES,
  MAX_RULE_MATCH,
  MAX_RULE_REASON,
  type RuleTool,
  type Settings,
} from '@fd/shared';
import { useState } from 'react';

const TOOLS: readonly { value: RuleTool; label: string }[] = [
  { value: 'Bash', label: 'Runs a command' },
  { value: 'Edit', label: 'Changes a file' },
  { value: 'Write', label: 'Writes a whole file' },
  { value: 'any', label: 'Any call, reads included' },
];
const ACTIONS = { ask: 'Always ask me', deny: 'Never allow' } as const;

/** A rule in a few words, for its row. */
const ruleText = (r: FlightRule) =>
  `${ACTIONS[r.action]}: ${TOOLS.find((t) => t.value === r.tool)?.label.toLowerCase()} `;

/**
 * Settings, Rules (docs/SPEC.md, Rules for every flight; #519): the calls every flight is refused,
 * and the ones that always come to the user as a card. The user's alone: the page is protected
 * from window control, and set_settings refuses the section.
 */
export function RulesSettings({
  settings,
  onSaveSettings,
}: {
  settings: Settings;
  onSaveSettings: (settings: Settings) => Promise<void> | void;
}) {
  const own = settings.rules ?? [];
  const [adding, setAdding] = useState<{
    tool: RuleTool;
    match: string;
    action: FlightRule['action'];
    reason: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The daemon refuses a rule that could match nothing, and says why.
  const save = async (rules: FlightRule[]): Promise<boolean> => {
    const { rules: _old, ...rest } = settings;
    setError(null);
    try {
      await onSaveSettings(rules.length ? { ...rest, rules } : rest);
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    }
  };
  const add = async () => {
    if (!adding) return;
    const { reason, ...rest } = adding;
    const made = FlightRule.safeParse({ ...rest, ...(reason.trim() ? { reason } : {}) });
    if (!made.success) {
      setError('Say what the rule matches.');
      return;
    }
    const { tool, match, action } = made.data;
    if (own.some((r) => r.tool === tool && r.match === match && r.action === action)) {
      setError('That rule is there already.');
      return;
    }
    if (await save([...own, made.data])) setAdding(null);
  };

  return (
    <div className="mission-templates-settings">
      <p className="muted">
        For every flight, whatever its permission mode, from its next call on. A rule only refuses a
        call or asks you; none makes anything allowed.
      </p>
      <p className="muted">
        A command is matched from its start, word by word: <code>git push</code> covers{' '}
        <code>git push origin main</code>. Each part of a longer command is checked, so{' '}
        <code>git add . && git push</code> is covered too, and so are pipes, subshells, and what{' '}
        <code>bash -c</code> or <code>sudo</code> runs. When FlightDirector cannot tell what a
        command runs, it asks you. What a script or a program does inside is not seen. A file is
        matched by its path in the flight's folder, or by name at any depth: <code>.env</code>,{' '}
        <code>migrations/**</code>. So a rule stops the ordinary case; it is not a wall.
      </p>
      <ul className="template-list">
        {own.map((r, index) => (
          <li key={`${r.tool} ${r.action} ${r.match}`}>
            <span className="template-goal" title={r.reason}>
              {ruleText(r)}
              <code>{r.match}</code>
              {r.reason ? ` (${r.reason})` : ''}
            </span>
            <button
              type="button"
              title={`Remove the rule for ${r.match}`}
              onClick={() => void save(own.filter((_, i) => i !== index))}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      {own.length === 0 && !adding && <p className="muted">No rules yet.</p>}
      {adding ? (
        <form
          className="template-editor"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <div className="row">
            <select
              aria-label="What the rule does"
              value={adding.action}
              onChange={(e) => setAdding({ ...adding, action: e.target.value as 'ask' | 'deny' })}
            >
              <option value="ask">{ACTIONS.ask}</option>
              <option value="deny">{ACTIONS.deny}</option>
            </select>
            <select
              aria-label="Which calls"
              value={adding.tool}
              onChange={(e) => setAdding({ ...adding, tool: e.target.value as RuleTool })}
            >
              {TOOLS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          <input
            value={adding.match}
            maxLength={MAX_RULE_MATCH}
            spellCheck={false}
            aria-label="What it matches"
            placeholder={
              adding.tool === 'Bash'
                ? 'The start of a command, for example git push'
                : 'A file, folder, or pattern, for example .env'
            }
            // biome-ignore lint/a11y/noAutofocus: opened on request, ready to type
            autoFocus
            onChange={(e) => setAdding({ ...adding, match: e.target.value })}
          />
          <input
            value={adding.reason}
            maxLength={MAX_RULE_REASON}
            aria-label="Why, told to Claude"
            placeholder="Why, told to Claude (optional)"
            onChange={(e) => setAdding({ ...adding, reason: e.target.value })}
          />
          <div className="row">
            <button type="submit" className="primary">
              Save rule
            </button>
            <button
              type="button"
              onClick={() => {
                setAdding(null);
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          disabled={own.length >= MAX_FLIGHT_RULES}
          title="Refuse a kind of call in every flight, or always be asked about it"
          onClick={() => {
            setError(null);
            setAdding({ tool: 'Bash', match: '', action: 'ask', reason: '' });
          }}
        >
          Add rule
        </button>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
