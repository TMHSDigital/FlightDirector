// Settings, Assistant: the user's standing notes for it (#697). The user's alone, like the whole
// page: data-assistant-protected, and no tool of the Assistant's changes them.
import { MAX_ASSISTANT_NOTES } from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import { RestartAssistant } from './RestartAssistant';

export function AssistantNotesSettings({
  notes,
  onSave,
  onRestart,
}: {
  /** As saved; '' for none. */
  notes: string;
  onSave: (notes: string | undefined) => void;
  onRestart: () => Promise<unknown>;
}) {
  const [text, setText] = useState(notes);
  const [changed, setChanged] = useState(false);
  const save = () => {
    const next = text.trim();
    if (next === notes) return;
    setChanged(true);
    onSave(next || undefined);
  };
  // Settings closed with a key leaves the box without a blur: what was typed is saved then too.
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => () => latest.current(), []);

  return (
    <div className="assistant-notes" data-assistant-protected>
      <label
        className="settings-field"
        title="Given to the Assistant at the start of its session, for every conversation. Only you can change them."
      >
        <span>Your notes for the Assistant</span>
        <textarea
          rows={5}
          value={text}
          maxLength={MAX_ASSISTANT_NOTES}
          placeholder={
            'For example:\n"acme" means D:\\work\\acme-api.\nAlways suggest plan mode first.\nKeep summaries to three lines.'
          }
          onChange={(e) => setText(e.target.value)}
          onBlur={save}
          aria-describedby="assistant-notes-help"
          data-assistant-protected
        />
      </label>
      <p className="muted" id="assistant-notes-help">
        What it should always know or do, so you need not say it again. It reads them when it
        starts. They are wishes: they change nothing about what it may do.{' '}
        {text.length.toLocaleString('en')} of {MAX_ASSISTANT_NOTES.toLocaleString('en')} characters.
      </p>
      <RestartAssistant
        onRestart={onRestart}
        idle={changed ? 'Saved. Restart it to use them now.' : ''}
      />
    </div>
  );
}
