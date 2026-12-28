// Settings, Assistant: a restart, so what applies at the Assistant's start (its notes, Remote
// Control) applies now. Its conversation goes on.
import { useState } from 'react';
import { useBoard } from './store';

export function RestartAssistant({
  onRestart,
  idle,
}: {
  /** Stop the Assistant and start it again on its conversation. */
  onRestart: () => Promise<unknown>;
  /** What to say beside the button while no restart was asked for. */
  idle: string;
}) {
  const running = useBoard((s) => s.flights.some((f) => f.role === 'assistant' && !f.exit));
  const [restart, setRestart] = useState<{ busy: boolean; text: string | null }>({
    busy: false,
    text: null,
  });
  return (
    <div className="row assistant-restart">
      <button
        type="button"
        disabled={!running || restart.busy}
        title="Stop the Assistant and start it again on the same conversation, so these settings apply now."
        onClick={() => {
          setRestart({ busy: true, text: null });
          onRestart().then(
            () => setRestart({ busy: false, text: 'The Assistant started again.' }),
            (err: unknown) =>
              setRestart({
                busy: false,
                text: `Could not restart it: ${err instanceof Error ? err.message : String(err)}`,
              }),
          );
        }}
        data-assistant-protected
      >
        {restart.busy ? 'Restarting...' : 'Restart the Assistant'}
      </button>
      <span className="muted" role="status">
        {restart.text ?? idle}
      </span>
    </div>
  );
}
