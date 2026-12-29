import {
  errorText,
  type FlightInfo,
  type MoveDraft,
  type MoveItem,
  type MoveRequest,
  type MoveStatus,
  parentFolder,
  validFolderName,
} from '@fd/shared';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useDialogFocus } from './dialogFocus';
import { PROTECTED_MARK } from './handsOff';
import { bytesText } from './ImageView';
import { flightLabel } from './layout';
import { useBoard } from './store';

/** How often the dialog asks how far the packing has got. */
const POLL_MS = 300;

export interface MoveApi {
  moveDraft(flightId: string): Promise<MoveDraft>;
  move(flightId: string, request: MoveRequest): Promise<MoveStatus>;
  moveStatus(id: string): Promise<MoveStatus>;
  cancelMove(id: string): Promise<MoveStatus>;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** One thing to take or leave: a checkbox, its name, and what is known of it. */
function Pick({
  on,
  disabled,
  secret,
  onChange,
  children,
  note,
}: {
  on: boolean;
  disabled?: boolean;
  secret?: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
  note: string;
}) {
  return (
    <li>
      <label>
        <input
          type="checkbox"
          checked={on}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="move-name">{children}</span>
        {secret && <span className="handoff-warning">may hold a secret</span>}
        <span className="muted">{note}</span>
      </label>
    </li>
  );
}

/**
 * Move to another computer (docs/SPEC.md, Moving to another computer; #687): what another PC needs
 * to go on with this flight's work, picked here, then written into one file. Everything that stays
 * behind is named before anything is written and again at the end.
 */
export function MoveDialog({
  flight,
  api,
  onClose,
}: {
  flight: FlightInfo;
  api: MoveApi;
  onClose: () => void;
}) {
  const dialog = useDialogFocus<HTMLDivElement>();
  const [draft, setDraft] = useState<MoveDraft | null>(null);
  /** What the user ticked or unticked; the rest is as the list proposes. */
  const [picks, setPicks] = useState<Record<string, boolean>>({});
  const [edited, setEdited] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [job, setJob] = useState<MoveStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // As it is now: it may finish or exit while the dialog is open.
  const now = useBoard((s) => s.flights.find((f) => f.id === flight.id)) ?? flight;

  const latest = useRef(api);
  latest.current = api;
  const look = useCallback(() => latest.current.moveDraft(flight.id).then(setDraft), [flight.id]);
  useEffect(() => {
    look().catch((err: unknown) => setError(errorText(err)));
  }, [look]);

  const running = job?.state === 'running' ? job.id : null;
  useEffect(() => {
    if (!running) return;
    let stop = false;
    const tick = async () => {
      try {
        const next = await latest.current.moveStatus(running);
        if (stop) return;
        setJob(next);
        if (next.state === 'running') setTimeout(tick, POLL_MS);
        else if (next.state === 'failed') {
          setError(next.error ?? 'The package could not be made.');
          // The list as it is now, for another try.
          await look().catch(() => {});
        }
      } catch (err) {
        if (!stop) {
          setJob(null);
          setError(errorText(err));
        }
      }
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [running, look]);

  const on = (key: string, proposed: boolean) => picks[key] ?? proposed;
  const set = (key: string) => (value: boolean) => setPicks((p) => ({ ...p, [key]: value }));
  // A branch made when work came back holds what the other computer had (#690).
  const wanted = (b: { name: string; unpushed: number }) =>
    b.unpushed > 0 && !b.name.startsWith('moved-back-');
  // Never ticked for the user: a file whose name says it holds a secret, and anything ignored.
  const branches = (draft?.branches ?? []).filter((b) => on(`branch:${b.name}`, wanted(b)));
  const stashes = (draft?.stashes ?? []).filter((s) => on(`stash:${s.sha}`, !s.secret));
  const secretChange = draft?.changes.some((c) => c.secret) ?? false;
  const canChange = (draft?.changed ?? 0) > 0 && !draft?.changesProblem;
  const changes = canChange && on('changes', !secretChange);
  const itemOn = (i: MoveItem, proposed: boolean) =>
    !i.tooBig && on(`item:${i.path}`, proposed && !i.secret);
  const items = [
    ...(draft?.untracked ?? []).filter((i) => itemOn(i, true)),
    ...(draft?.ignored ?? []).filter((i) => itemOn(i, false)),
  ];
  const size = items.reduce((n, i) => n + i.size, 0);
  const secrets = [
    ...items.filter((i) => i.secret).map((i) => i.path),
    ...stashes.filter((s) => s.secret).map((s) => s.message),
    ...(changes ? (draft?.changes ?? []).filter((c) => c.secret).map((c) => c.path) : []),
  ];

  const handoff = edited ?? draft?.handoff ?? '';
  const parent = folder ?? (draft ? parentFolder(flight.worktree?.repo ?? draft.root) : '');
  const file = name ?? draft?.file ?? '';
  const fileOk = validFolderName(file) && /\.zip$/i.test(file);
  const packing = running !== null || busy;
  const done = job?.state === 'done' ? job : null;
  // The form and its focus are gone then: the keyboard stays in the dialog.
  const ended = done !== null;
  useEffect(() => {
    if (ended) dialog.current?.focus();
  }, [ended, dialog]);
  const ready = !packing && draft !== null && handoff.trim() !== '' && parent !== '' && fileOk;

  const submit = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      setJob(
        await api.move(flight.id, {
          state: draft.state,
          parent,
          file,
          handoff: handoff.trim(),
          branches: branches.map((b) => b.name),
          stashes: stashes.map((s) => s.sha),
          changes,
          items: items.map((i) => i.path),
        }),
      );
    } catch (err) {
      setError(errorText(err));
      await look().catch(() => {});
    } finally {
      setBusy(false);
    }
  };
  const dismiss = () => {
    if (packing) return;
    if (!done && edited !== null && !window.confirm('Close and discard your changes to the text?'))
      return;
    onClose();
  };
  const ignored = (cache: boolean) => (draft?.ignored ?? []).filter((i) => i.cache === cache);
  const line = (i: MoveItem, proposed: boolean) => (
    <Pick
      key={i.path}
      on={itemOn(i, proposed)}
      disabled={i.tooBig || packing}
      secret={i.secret}
      onChange={set(`item:${i.path}`)}
      note={
        i.tooBig
          ? 'too much to pack'
          : `${i.path.endsWith('/') ? `${count(i.files, 'file')}, ` : ''}${bytesText(i.size)}`
      }
    >
      {i.path}
    </Pick>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog; Close does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: Close is the keyboard path
    <div className="switcher-backdrop" onClick={dismiss}>
      <div
        ref={dialog}
        tabIndex={-1}
        // It stops a flight and writes a file: the user's own, not window control's.
        {...PROTECTED_MARK}
        className="settings feedback handoff move"
        role="dialog"
        aria-modal="true"
        aria-label="Move to another computer"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') dismiss();
        }}
      >
        <div className="hotkeys-head">
          <span>Move {flightLabel(flight)} to another computer</span>
          {done && (
            <button type="button" onClick={dismiss}>
              Close
            </button>
          )}
        </div>
        {done ? (
          <div className="feedback-form">
            <p role="status">
              Packed into <strong className="move-path">{done.path}</strong>
              {done.size !== null && `, ${bytesText(done.size)}`}.
            </p>
            <p>
              Copy that file to the other computer yourself, such as on a USB drive. There, choose
              Open a moved project... in Launch.
            </p>
            <p className="muted">
              The file is not encrypted: anyone who has it can read it. SHA-256:{' '}
              <span className="move-path">{done.sha256}</span>
            </p>
            <LeftOut lines={done.leftOut} open />
          </div>
        ) : (
          <form
            className="feedback-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (ready) void submit();
            }}
          >
            <p className="muted">
              Puts the work that is only on this computer into one file. The project here is only
              read, and nothing is uploaded.
            </p>
            {!draft && !error && <p role="status">Reading the project...</p>}
            {draft && (
              <fieldset className="move-list" disabled={packing}>
                <legend className="sr-only">What goes in</legend>
                <h3>Commits</h3>
                <ul>
                  <Pick
                    on
                    disabled
                    onChange={() => {}}
                    note={
                      draft.unpushed > 0
                        ? `${count(draft.unpushed, 'commit')} not pushed`
                        : 'all pushed'
                    }
                  >
                    {draft.branch ?? 'No branch (detached HEAD)'}
                  </Pick>
                  {draft.branches.map((b) => (
                    <Pick
                      key={b.name}
                      on={on(`branch:${b.name}`, wanted(b))}
                      onChange={set(`branch:${b.name}`)}
                      note={
                        b.unpushed > 0 ? `${count(b.unpushed, 'commit')} not pushed` : 'all pushed'
                      }
                    >
                      {b.name}
                    </Pick>
                  ))}
                </ul>
                {draft.stashes.length > 0 && (
                  <>
                    <h3>Stashes</h3>
                    <ul>
                      {draft.stashes.map((s) => (
                        <Pick
                          key={s.sha}
                          on={on(`stash:${s.sha}`, !s.secret)}
                          secret={s.secret}
                          onChange={set(`stash:${s.sha}`)}
                          note=""
                        >
                          {s.message}
                        </Pick>
                      ))}
                    </ul>
                  </>
                )}
                {(draft.changed > 0 || draft.changesProblem) && (
                  <>
                    <h3>Uncommitted changes</h3>
                    <ul>
                      <Pick
                        on={changes}
                        disabled={!canChange}
                        secret={secretChange}
                        onChange={set('changes')}
                        note={draft.changesProblem ?? ''}
                      >
                        {draft.changesProblem
                          ? 'Cannot be packed'
                          : count(draft.changed, 'changed file')}
                      </Pick>
                    </ul>
                    {draft.changes.length > 0 && (
                      <details>
                        <summary>Show the files</summary>
                        <ul className="move-files">
                          {draft.changes.map((c) => (
                            <li key={c.path}>{c.path}</li>
                          ))}
                          {draft.changed > draft.changes.length && (
                            <li>and {draft.changed - draft.changes.length} more</li>
                          )}
                        </ul>
                      </details>
                    )}
                  </>
                )}
                {draft.untracked.length > 0 && (
                  <>
                    <h3>Files not in git yet</h3>
                    <ul>{draft.untracked.map((i) => line(i, true))}</ul>
                  </>
                )}
                {ignored(false).length > 0 && (
                  <>
                    <h3>Files git ignores</h3>
                    <p className="muted">Tick what the other computer needs, such as notes.</p>
                    <ul>{ignored(false).map((i) => line(i, false))}</ul>
                  </>
                )}
                {ignored(true).length > 0 && (
                  <details>
                    <summary>
                      Caches and build output stay here (
                      {bytesText(ignored(true).reduce((n, i) => n + i.size, 0))})
                    </summary>
                    <ul>{ignored(true).map((i) => line(i, false))}</ul>
                  </details>
                )}
                <LeftOut lines={draft.leftOut} />
              </fieldset>
            )}
            {secrets.length > 0 && (
              <p className="handoff-warning" role="status">
                These may hold a password or key, and the file is not encrypted:{' '}
                {secrets.join(', ')}
              </p>
            )}
            {draft && draft.committedSecrets.length > 0 && (
              <p className="handoff-warning">
                Commits that are not pushed hold files that may hold a secret, and go in with their
                branch: {draft.committedSecrets.join(', ')}
              </p>
            )}
            {draft && draft.running.length > 0 && (
              <p className="handoff-warning">
                Still at work in this project: {draft.running.join(', ')}. If they change it while
                it is packed, the packing stops and says so.
              </p>
            )}
            <label className="move-text">
              <span>Handoff, the first prompt on the other computer</span>
              <textarea
                rows={8}
                maxLength={20_000}
                disabled={draft === null || packing}
                value={handoff}
                onChange={(e) => setEdited(e.target.value)}
              />
            </label>
            <div className="handoff-field">
              <label htmlFor="move-folder">Save in</label>
              <input
                id="move-folder"
                value={parent}
                maxLength={1000}
                spellCheck={false}
                disabled={packing}
                onChange={(e) => setFolder(e.target.value)}
              />
              <button
                type="button"
                disabled={packing}
                onClick={() =>
                  void window.fd.pickFolder('package').then((p) => {
                    if (typeof p === 'string') setFolder(p);
                  })
                }
              >
                Choose...
              </button>
            </div>
            <div className="handoff-field">
              <label htmlFor="move-file">File</label>
              <input
                id="move-file"
                value={file}
                maxLength={200}
                spellCheck={false}
                disabled={packing}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            {draft && !fileOk && (
              <p className="error">Use a file name Windows allows, ending in .zip.</p>
            )}
            {!now.exit && (
              <p className="muted">
                {flightLabel(flight)} is stopped first
                {now.status === 'working' || now.status === 'background'
                  ? ', in the middle of what it is doing now'
                  : ''}
                . It stays in the list, and you can still resume it.
              </p>
            )}
            {running && (
              <div className="clone-progress" role="status">
                <progress max={100} value={job?.percent ?? undefined} />
                <span>
                  {job?.phase ?? 'Starting'}
                  {job?.percent != null ? ` ${job.percent}%` : '...'}
                </span>
              </div>
            )}
            {job?.state === 'cancelled' && !error && (
              <p role="status">Stopped. The unfinished file was removed.</p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              {items.length > 0 && (
                <span className="muted move-size">
                  Files picked: {bytesText(size)}, before packing
                </span>
              )}
              {running ? (
                <button
                  type="button"
                  onClick={() =>
                    void api.cancelMove(running).then(setJob, (e) => setError(errorText(e)))
                  }
                >
                  Stop packing
                </button>
              ) : (
                <>
                  <button type="button" className="quiet" disabled={packing} onClick={dismiss}>
                    Cancel
                  </button>
                  <button type="submit" className="primary" disabled={!ready}>
                    {busy ? 'Starting...' : now.exit ? 'Pack' : 'Stop it and pack'}
                  </button>
                </>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

/** What is not in the package, by name. */
function LeftOut({ lines, open = false }: { lines: string[]; open?: boolean }) {
  return (
    <details open={open}>
      <summary>Not in the file</summary>
      <ul className="move-files">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </details>
  );
}
