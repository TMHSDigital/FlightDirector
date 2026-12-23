import { useEffect, useState } from 'react';

/** Says what the last start did with a switch to moved work that was cut off (#690), until read. */
export function MovedCutOff({
  api,
}: {
  api: { movedNotice(): Promise<string | null>; movedNoticeSeen(): Promise<void> };
}) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    api.movedNotice().then(
      (t) => here && setText(t),
      () => {},
    );
    return () => {
      here = false;
    };
  }, [api]);
  if (text === null) return null;
  return (
    <p className="board-notice" role="status">
      <span>{text}</span>
      <button
        type="button"
        onClick={() => {
          setText(null);
          void api.movedNoticeSeen().catch(() => {});
        }}
      >
        Dismiss
      </button>
    </p>
  );
}
