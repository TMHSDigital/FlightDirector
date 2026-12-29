import {
  errorText,
  type FlightInfo,
  type MovedBackRequest,
  type MovedBackStatus,
  type MovedLook,
  type MovedOpenRequest,
  type MovedStatus,
  parentFolder,
  showHidden,
  validFolderName,
} from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import { useDialogFocus } from './dialogFocus';
import { PROTECTED_MARK } from './handsOff';
import { bytesText } from './ImageView';
import { MovedBack } from './MovedBack';

/** How often the dialog asks how far the setup has got. */
const POLL_MS = 300;
/** The most a first prompt may hold (FirstPrompt). */
const MAX_TEXT = 20_000;

export interface MovedApi {
  lookMoved(file: string): Promise<MovedLook>;
  openMoved(request: MovedOpenRequest): Promise<MovedStatus>;
  movedStatus(id: string): Promise<MovedStatus>;
  cancelMoved(id: string): Promise<MovedStatus>;
  startMoved(cwd: string, prompt: string): Promise<FlightInfo>;
  bringBack(request: MovedBackRequest): Promise<MovedBackStatus>;
  backStatus(id: string): Promise<MovedBackStatus>;
  /** Compare it with the folder again. */
  backAgain(id: string): Promise<MovedBackStatus>;
  /** Switch the folder: the user's yes to the plan with this state. */
  backSwitch(id: string, state: string): Promise<MovedBackStatus>;
  /** Stop it, or let go of the copy of the package once it is no longer needed. */
  closeBack(id: string): Promise<MovedBackStatus>;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Open a moved project (docs/SPEC.md, Moving to another computer; #688): pick the file another PC
 * packed, read what it holds, set it up in a new folder, and see how the result compares; or bring
 * it back into the project it came from (#690, MovedBack). The
 * package may come from anyone, so nothing starts by itself: a flight only on the last page, with
 * the handoff text in sight.
 */
export function MovedDialog({
  api,
  recent,
  onStarted,
  onClose,
}: {
  api: MovedApi;
  /** Recent folders, newest first: the first one's parent is where the project goes by default. */
  recent: () => Promise<readonly string[]>;
  onStarted: (flight: FlightInfo) => void;
  onClose: () => void;
}) {
  const dialog = useDialogFocus<HTMLDivElement>();
  const [file, setFile] = useState('');
  const [look, setLook] = useState<(MovedLook & { file: string }) | null>(null);
  const [parent, setParent] = useState('');
  const [folder, setFolder] = useState('');
  const [useOrigin, setUseOrigin] = useState(true);
  const [job, setJob] = useState<MovedStatus | null>(null);
  /** Back into a project that is there, instead of a new folder. */
  const [toProject, setToProject] = useState(false);
  const [project, setProject] = useState('');
  const [back, setBack] = useState<MovedBackStatus | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(api);
  latest.current = api;

  const running = job?.state === 'running' ? job.id : null;
  useEffect(() => {
    if (!running) return;
    let stop = false;
    const tick = async () => {
      try {
        const next = await latest.current.movedStatus(running);
        if (stop) return;
        setJob(next);
        if (next.state === 'running') setTimeout(tick, POLL_MS);
        else if (next.state === 'failed') setError(next.error ?? 'It could not be set up.');
      } catch (err) {
        if (stop) return;
        setJob(null);
        setError(errorText(err));
      }
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [running]);

  const backRunning = back?.state === 'running' ? back.id : null;
  useEffect(() => {
    if (!backRunning) return;
    let stop = false;
    const tick = async () => {
      try {
        const next = await latest.current.backStatus(backRunning);
        if (stop) return;
        setBack(next);
        if (next.state === 'running') setTimeout(tick, POLL_MS);
        else if (!next.added) setError(next.error);
      } catch (err) {
        if (stop) return;
        setBack(null);
        setError(errorText(err));
      }
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [backRunning]);
  // The daemon keeps a copy of the package until the dialog lets go of it.
  const backId = useRef<string | null>(null);
  backId.current = back?.id ?? null;
  useEffect(
    () => () => {
      if (backId.current) void latest.current.closeBack(backId.current).catch(() => {});
    },
    [],
  );

  const done = job?.state === 'done' ? job : null;
  const switched = back?.switched ?? null;
  const page = done || switched ? 'done' : back?.added ? 'back' : look ? 'contents' : 'pick';
  // Each page replaces the last one with its focus: the keyboard stays in the dialog.
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the page or its buttons change
  useEffect(() => {
    if (!first.current) dialog.current?.focus();
    first.current = false;
  }, [page, running, backRunning, dialog]);

  const locked = busy || running !== null || backRunning !== null;
  const act = async (step: () => Promise<void>) => {
    if (locked) return;
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const read = (path: string) =>
    act(async () => {
      const [found, folders] = await Promise.all([
        api.lookMoved(path),
        recent().catch(() => [] as readonly string[]),
      ]);
      setLook({ ...found, file: path });
      setText(found.handoff);
      setFolder(found.manifest.project);
      // It was packed here: most likely the work is on its way back.
      setToProject(found.backTo.length > 0);
      setProject(found.backTo[0] ?? '');
      setParent((p) => p || parentFolder(folders[0] ?? path));
    });
  const choose = async () => {
    const picked = await window.fd.pickPackage();
    if (typeof picked !== 'string') return;
    setFile(picked);
    await read(picked);
  };
  const folderOk = validFolderName(folder);
  const m = look?.manifest;
  const setUp = () =>
    act(async () => {
      if (!look) return;
      setJob(
        await api.openMoved({
          file: look.file,
          seal: look.seal,
          parent,
          folder,
          useOrigin: useOrigin && m?.origin != null,
        }),
      );
    });
  const bring = () =>
    act(async () => {
      if (look) {
        setBack(await api.bringBack({ file: look.file, seal: look.seal, folder: project.trim() }));
      }
    });
  const place = done?.path ?? back?.path;
  const start = () =>
    act(async () => {
      if (place) onStarted(await api.startMoved(place, text.trim()));
    });
  const dismiss = () => {
    if (!locked) onClose();
  };
  const result = done ?? switched;
  const failed = result?.checks.some((c) => !c.ok) ?? false;
  const problem = error && (
    <p className="error" role="alert">
      {error}
    </p>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog; Close does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: Close is the keyboard path
    <div className="switcher-backdrop" onClick={dismiss}>
      <div
        ref={dialog}
        tabIndex={-1}
        // It writes a folder and starts a flight on someone's text: the user's own to decide.
        {...PROTECTED_MARK}
        className="settings feedback handoff move"
        role="dialog"
        aria-modal="true"
        aria-label="Open a moved project"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') dismiss();
        }}
      >
        <div className="hotkeys-head">
          <span>Open a moved project</span>
          {/* Once something is set up or added there is nothing to cancel: Close, at the top. */}
          {(done || back?.added) && (
            <button type="button" disabled={locked} onClick={dismiss}>
              Close
            </button>
          )}
        </div>
        {page === 'pick' && (
          <form
            className="feedback-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (file.trim()) void read(file.trim());
            }}
          >
            <p className="muted">
              Sets up a project that Move to another computer... packed on another PC, in a new
              folder here, or brings the work back into the project it came from. You see what the
              file holds before anything is written.
            </p>
            <div className="handoff-field">
              <label htmlFor="moved-file">File</label>
              <input
                id="moved-file"
                value={file}
                maxLength={1000}
                spellCheck={false}
                disabled={locked}
                placeholder="The .zip from the other PC"
                onChange={(e) => setFile(e.target.value)}
              />
              <button type="button" disabled={locked} onClick={() => void choose()}>
                Choose...
              </button>
            </div>
            {problem}
            <div className="dialog-actions">
              <button type="button" className="quiet" disabled={locked} onClick={dismiss}>
                Cancel
              </button>
              <button type="submit" className="primary" disabled={locked || !file.trim()}>
                {busy ? 'Reading...' : 'Look inside'}
              </button>
            </div>
          </form>
        )}
        {page === 'contents' && look && m && (
          <form
            className="feedback-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (toProject) {
                if (project.trim()) void bring();
              } else if (parent && folderOk) void setUp();
            }}
          >
            <p className="handoff-warning">
              Only go on if you know who made this file. Nothing has been written yet.
            </p>
            <section className="move-list" aria-label="What the file holds">
              <h3>Project</h3>
              <ul className="move-facts">
                <li>
                  {showHidden(m.project)}, from the flight {showHidden(m.name)}
                </li>
                <li>Origin: {m.origin ?? 'none'}</li>
                <li>
                  Checked out: {count(m.checkout.files, 'file')}, {bytesText(m.checkout.bytes)}
                </li>
              </ul>
              <h3>Commits</h3>
              <ul className="move-facts">
                <li>
                  {m.head.branch ?? 'No branch (detached HEAD)'}{' '}
                  <span className="muted">{m.head.sha.slice(0, 12)}, checked out</span>
                </li>
                {m.branches
                  .filter((b) => b.name !== m.head.branch)
                  .map((b) => (
                    <li key={b.name}>
                      {b.name} <span className="muted">{b.sha.slice(0, 12)}</span>
                    </li>
                  ))}
                {m.stashes.map((s) => (
                  <li key={s.sha}>
                    Stash: {showHidden(s.message)} <span className="muted">becomes a branch</span>
                  </li>
                ))}
              </ul>
              <Files
                title={`Uncommitted changes: ${count(m.changes?.files.length ?? 0, 'file')}`}
                files={(m.changes?.files ?? []).map((f) => f.path)}
              />
              <Files
                title={`Other files: ${m.files.length}, ${bytesText(m.files.reduce((n, f) => n + f.size, 0))}`}
                files={m.files.map(
                  (f) => `${f.path} (${bytesText(f.size)}${f.ignored ? ', git ignores it' : ''})`,
                )}
              />
              <Files title="Not in the file" files={m.leftOut} />
            </section>
            <ClaudeFiles files={look.claudeFiles} />
            <label className="move-text">
              <span>Handoff, which you can change before a flight starts with it</span>
              <textarea rows={8} readOnly value={look.handoff} />
            </label>
            <fieldset className="move-where" disabled={locked}>
              <legend>Where to</legend>
              <label>
                <input
                  type="radio"
                  name="moved-where"
                  checked={!toProject}
                  onChange={() => setToProject(false)}
                />
                A new folder
              </label>
              <label>
                <input
                  type="radio"
                  name="moved-where"
                  checked={toProject}
                  onChange={() => setToProject(true)}
                />
                Back into a project that is already here
              </label>
            </fieldset>
            {toProject && (
              <>
                <div className="handoff-field">
                  <label htmlFor="moved-project">Project</label>
                  <input
                    id="moved-project"
                    value={project}
                    maxLength={1000}
                    spellCheck={false}
                    disabled={locked}
                    list="moved-projects"
                    onChange={(e) => setProject(e.target.value)}
                  />
                  <datalist id="moved-projects">
                    {look.backTo.map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() =>
                      void window.fd.pickFolder('back').then((p) => {
                        if (typeof p === 'string') setProject(p);
                      })
                    }
                  >
                    Choose...
                  </button>
                </div>
                <p className="muted">
                  First the work is only added, as new branches of its own. Your files change only
                  if you say yes on the next page.
                </p>
              </>
            )}
            {!toProject && (
              <>
                <div className="handoff-field">
                  <label htmlFor="moved-parent">Put it in</label>
                  <input
                    id="moved-parent"
                    value={parent}
                    maxLength={1000}
                    spellCheck={false}
                    disabled={locked}
                    onChange={(e) => setParent(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() =>
                      void window.fd.pickFolder('moved').then((p) => {
                        if (typeof p === 'string') setParent(p);
                      })
                    }
                  >
                    Choose...
                  </button>
                </div>
                <div className="handoff-field">
                  <label htmlFor="moved-folder">Folder</label>
                  <input
                    id="moved-folder"
                    value={folder}
                    maxLength={200}
                    spellCheck={false}
                    disabled={locked}
                    onChange={(e) => setFolder(e.target.value)}
                  />
                </div>
                {!folderOk && <p className="error">Use a folder name Windows allows.</p>}
                {m.origin && (
                  <label className="move-origin">
                    <input
                      type="checkbox"
                      checked={useOrigin}
                      disabled={locked}
                      onChange={(e) => setUseOrigin(e.target.checked)}
                    />
                    <span>
                      Clone from {m.origin} first, with your own git sign-in. Without it, or with no
                      connection, only the file is used.
                    </span>
                  </label>
                )}
              </>
            )}
            {running && job && <Progress job={job} />}
            {backRunning && back && <Progress job={back} />}
            {back?.state === 'cancelled' && !error && (
              <p role="status">Stopped. Nothing was added to the project.</p>
            )}
            {job?.state === 'cancelled' && !error && (
              <p role="status">Stopped. The new folder was removed.</p>
            )}
            {problem}
            <div className="dialog-actions">
              {running || backRunning ? (
                <button
                  type="button"
                  onClick={() => {
                    const fail = (e: unknown) => setError(errorText(e));
                    if (running) void api.cancelMoved(running).then(setJob, fail);
                    if (backRunning) void api.closeBack(backRunning).then(setBack, fail);
                  }}
                >
                  Stop
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      setLook(null);
                      setJob(null);
                      setError(null);
                    }}
                  >
                    Another file
                  </button>
                  <button type="button" className="quiet" disabled={locked} onClick={dismiss}>
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="primary"
                    disabled={locked || (toProject ? !project.trim() : !parent || !folderOk)}
                  >
                    {busy ? 'Starting...' : toProject ? 'Bring it back' : 'Set it up'}
                  </button>
                </>
              )}
            </div>
          </form>
        )}
        {page === 'back' && back && (
          <>
            {backRunning && <Progress job={back} />}
            <MovedBack
              status={back}
              busy={locked}
              onAgain={() => void act(async () => setBack(await api.backAgain(back.id)))}
              onSwitch={(state) =>
                void act(async () => setBack(await api.backSwitch(back.id, state)))
              }
            />
            {problem}
          </>
        )}
        {result && (
          <form
            className="feedback-form"
            onSubmit={(e) => {
              e.preventDefault();
              void start();
            }}
          >
            <p role="status">
              {done ? 'Set up in' : 'Switched'} <strong className="move-path">{place}</strong>.{' '}
              {failed ? 'Not everything matches the file:' : 'It matches the file:'}
            </p>
            <ul className="move-checks">
              {result.checks.map((c) => (
                <li key={c.text} className={c.ok ? undefined : 'error'}>
                  {c.ok ? 'Matches: ' : 'Differs: '}
                  {c.text}
                </li>
              ))}
            </ul>
            {result.notes.length > 0 && (
              <>
                <h3>Good to know</h3>
                <ul className="move-notes">
                  {result.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </>
            )}
            <ClaudeFiles files={done?.claudeFiles ?? back?.plan?.runs ?? []} />
            <label className="move-text">
              <span>First prompt, from the handoff. Read it: Claude acts on it.</span>
              <textarea
                rows={10}
                disabled={busy}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            {text.trim().length > MAX_TEXT && (
              <p className="error">The text is too long for a first prompt. Shorten it.</p>
            )}
            {problem}
            <div className="dialog-actions">
              <button
                type="submit"
                className="primary"
                disabled={busy || !text.trim() || text.trim().length > MAX_TEXT}
              >
                {busy ? 'Starting...' : 'Start flight'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function Progress({ job }: { job: { phase: string | null; percent: number | null } }) {
  return (
    <div className="clone-progress" role="status">
      <progress max={100} value={job.percent ?? undefined} />
      <span>
        {job.phase ?? 'Starting'}
        {job.percent !== null ? ` ${job.percent}%` : '...'}
      </span>
    </div>
  );
}

export function Files({ title, files }: { title: string; files: readonly string[] }) {
  if (files.length === 0) return null;
  return (
    <details open={files.length <= 12}>
      <summary>{title}</summary>
      <ul className="move-files">
        {files.map((f) => (
          <li key={f}>{showHidden(f)}</li>
        ))}
      </ul>
    </details>
  );
}

/** Settings, hooks, and MCP servers for Claude Code can run commands once a flight starts. */
function ClaudeFiles({ files }: { files: readonly string[] }) {
  if (files.length === 0) return null;
  return (
    <div className="handoff-warning">
      <p>
        Claude Code follows these files, and settings, hooks, and MCP servers in them can run
        commands once a flight starts here. Look at them first if you did not write them:
      </p>
      <ul className="move-files">
        {files.map((f) => (
          <li key={f}>{showHidden(f)}</li>
        ))}
      </ul>
    </div>
  );
}
