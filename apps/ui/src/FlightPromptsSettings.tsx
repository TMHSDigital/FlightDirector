import {
  errorText,
  MAX_FLIGHT_PROMPT_TEXT,
  MAX_FLIGHT_PROMPTS,
  MAX_TEMPLATE_NAME,
  type Settings,
} from '@fd/shared';
import { useState } from 'react';
import { withFlightPrompt } from './flightPrompts';

/**
 * Settings, Prompts (#607): the follow-ups the user sends again and again, each a chip above the
 * list view's prompt box, the flight list's selection bar, and the Launch dialog's first prompts.
 */
export function FlightPromptsSettings({
  settings,
  onSaveSettings,
}: {
  settings: Settings;
  onSaveSettings: (settings: Settings) => Promise<void> | void;
}) {
  const own = settings.flightPrompts ?? [];
  // The prompt being written: a new one (index null), or one already kept.
  const [editing, setEditing] = useState<{
    index: number | null;
    name: string;
    text: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = (flightPrompts: Settings['flightPrompts']) => {
    const next = { ...settings, flightPrompts };
    // An empty list is left out, as the schema wants.
    if (!next.flightPrompts?.length) delete next.flightPrompts;
    void Promise.resolve(onSaveSettings(next)).catch((err: unknown) => setError(errorText(err)));
  };

  const saveEditing = () => {
    if (!editing) return;
    const made = withFlightPrompt(own, { name: editing.name, text: editing.text }, editing.index);
    if (typeof made === 'string') {
      setError(made);
      return;
    }
    setError(null);
    setEditing(null);
    save(made);
  };

  return (
    <div className="mission-templates-settings">
      <p className="muted">
        One click on a prompt's name fills it into the box above a flight's prompt: in the list
        view, for the flights selected in the flight list, and for a launch's first prompt. It is
        never sent until you send it.
      </p>
      <ul className="template-list">
        {own.map((p, index) => (
          <li key={p.name}>
            <span className="template-name">{p.name}</span>
            <span className="template-goal" title={p.text}>
              {p.text}
            </span>
            <button
              type="button"
              title={`Change ${p.name}`}
              onClick={() => {
                setError(null);
                setEditing({ index, name: p.name, text: p.text });
              }}
            >
              Edit
            </button>
            <button
              type="button"
              title={`Delete the prompt ${p.name}`}
              onClick={() => save(own.filter((_, i) => i !== index))}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
      {own.length === 0 && !editing && <p className="muted">No prompts yet.</p>}
      {editing ? (
        <div className="template-editor">
          <input
            value={editing.name}
            maxLength={MAX_TEMPLATE_NAME}
            aria-label="Prompt name"
            placeholder="Name on the chip, for example Run the tests"
            // biome-ignore lint/a11y/noAutofocus: opened on request, ready to type
            autoFocus
            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
          />
          <textarea
            rows={4}
            value={editing.text}
            maxLength={MAX_FLIGHT_PROMPT_TEXT}
            aria-label="Prompt text"
            placeholder="For example: Run the tests and fix what fails."
            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
          />
          <div className="row">
            <button type="button" className="primary" onClick={saveEditing}>
              Save prompt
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
          disabled={own.length >= MAX_FLIGHT_PROMPTS}
          title="Add a prompt for flights: its chip fills it in above a prompt box, and never sends it"
          onClick={() => {
            setError(null);
            setEditing({ index: null, name: '', text: '' });
          }}
        >
          Add prompt
        </button>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
