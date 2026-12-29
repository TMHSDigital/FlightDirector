import { useEffect, useRef, useState } from 'react';
import { UNDO_MS, type UndoClose } from './pendingClose';

/**
 * The foot of the flight list (docs/SPEC.md, Layouts; #207): below the part that scrolls, so it
 * always shows. After a Close it says what was closed and offers Undo for a few seconds (the
 * count stops while the pointer or focus is on it); what could not be done stays until dismissed.
 * Both are said to screen readers as they appear.
 */
export function ListFoot({
  undo,
  onUndo,
  onExpire,
  error,
  onDismissError,
  ms = UNDO_MS,
}: {
  undo: UndoClose | null;
  onUndo: () => void;
  /** The time for Undo is over. */
  onExpire: () => void;
  error: string | null;
  onDismissError: () => void;
  ms?: number;
}) {
  return (
    <div className="list-foot">
      {/* Always there, so what appears in it is announced. */}
      <div role="status">
        {undo && (
          <UndoLine
            key={undo.ids.join('\n')}
            text={undo.text}
            onUndo={onUndo}
            onExpire={onExpire}
            ms={ms}
          />
        )}
      </div>
      {error && (
        <p className="list-foot-line" role="alert">
          <span>{error}</span>
          <button type="button" className="quiet small" onClick={onDismissError}>
            Dismiss
          </button>
        </p>
      )}
    </div>
  );
}

function UndoLine({
  text,
  onUndo,
  onExpire,
  ms,
}: {
  text: string;
  onUndo: () => void;
  onExpire: () => void;
  ms: number;
}) {
  const [held, setHeld] = useState(false);
  const latestExpire = useRef(onExpire);
  latestExpire.current = onExpire;
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => latestExpire.current(), ms);
    return () => clearTimeout(timer);
  }, [held, ms]);
  return (
    <p
      className="list-foot-line"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span>{text}</span>
      <button
        type="button"
        className="quiet small"
        title="Show it in the list again. Nothing was closed yet: the close is sent when this line goes. Ctrl+Z in the flight list does the same."
        onClick={onUndo}
      >
        Undo
      </button>
    </p>
  );
}
