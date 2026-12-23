import { useState } from 'react';
import type { DaemonClient } from './client';
import { type PhoneView, useBoard } from './store';

/**
 * The phone page's three screens (docs/SPEC.md, Device access): the flight list first, one
 * terminal at a time, and the Files and Git panel. A bar at the foot switches between them.
 */
export function PhoneNav({
  needsYou,
  onTerminal,
  onPanel,
}: {
  /** Terminal was chosen. */
  onTerminal: () => void;
  /** How many things wait on the user, shown on Flights while another screen is up. */
  needsYou: number;
  /** Panel was chosen: open the side panel if it is closed. */
  onPanel: () => void;
}) {
  const view = useBoard((s) => s.phoneView);
  const go = (next: PhoneView) => {
    if (next === 'panel') onPanel();
    useBoard.setState({ phoneView: next });
    // After the screen is up, so the tile it opens has a size.
    if (next === 'main') setTimeout(onTerminal);
  };
  const tab = (id: PhoneView, label: string) => (
    <button
      type="button"
      className={view === id ? 'current' : ''}
      aria-current={view === id ? 'page' : undefined}
      onClick={() => go(id)}
    >
      {label}
      {id === 'list' && needsYou > 0 && view !== 'list' && (
        <span className="phone-nav-count" title={`${needsYou} waiting on you`}>
          {needsYou}
        </span>
      )}
    </button>
  );
  return (
    <nav className="phone-nav" aria-label="Screens">
      {tab('list', 'Flights')}
      {tab('main', 'Terminal')}
      {tab('panel', 'Files and Git')}
    </nav>
  );
}

const KEYS: readonly { label: string; title: string; data: string }[] = [
  { label: 'Esc', title: 'Escape', data: '\x1b' },
  { label: '↑', title: 'Up', data: '\x1b[A' },
  { label: '↓', title: 'Down', data: '\x1b[B' },
  { label: 'Tab', title: 'Tab', data: '\t' },
  { label: 'Enter', title: 'Enter', data: '\r' },
  { label: 'Ctrl+C', title: 'Interrupt', data: '\x03' },
];

/**
 * Typing into the shown flight from a phone, where a terminal's own keyboard handling is poor: a
 * line that is typed whole and sent with Enter, and the keys a phone keyboard lacks. It types as
 * the terminal does, so it answers a question in the tile as well as a prompt.
 */
export function PhoneKeys({ client, flightId }: { client: DaemonClient; flightId: string | null }) {
  const [text, setText] = useState('');
  if (!flightId) return null;
  return (
    <div className="phone-keys">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          // The text, then Enter on its own, as a person types it.
          if (text !== '') client.input(flightId, text);
          client.input(flightId, '\r');
          setText('');
        }}
      >
        <input
          value={text}
          aria-label="Type into this flight"
          placeholder="Type into this flight"
          autoCapitalize="off"
          autoCorrect="off"
          enterKeyHint="send"
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="primary">
          Send
        </button>
      </form>
      <div className="phone-keys-row">
        {KEYS.map((key) => (
          <button
            key={key.label}
            type="button"
            title={key.title}
            onClick={() => client.input(flightId, key.data)}
          >
            {key.label}
          </button>
        ))}
      </div>
    </div>
  );
}
