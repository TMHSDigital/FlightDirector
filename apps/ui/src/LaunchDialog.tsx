import {
  type CreateMissionRequest,
  errorText,
  FLIGHT_COLORS,
  type FlightInfo,
  type IssueList,
  type LaunchesState,
  SavedLaunch,
  type Settings,
} from '@fd/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CloneForm } from './CloneForm';
import type { LaunchApi } from './daemon';
import { useDialogFocus } from './dialogFocus';
import { filledWith } from './flightPrompts';
import type { HelpTopic } from './HelpDialog';
import {
  branchFor,
  fromIssue,
  launchTip,
  losesTypedText,
  MODES,
  notStartedNote,
  type Row,
  rowsFromFlights,
  rowsFromLaunch,
  samePath,
  startsFrom,
  templatesFrom,
  toggleOwnPrompt,
  typedText,
  uniqueName,
  withRepoBase,
} from './launchForm';
import { flightTitle, pathTail } from './layout';
import { MissionForm, nextCrewKey } from './MissionForm';
import {
  EMPTY_MISSION,
  formFromRequest,
  formLikePast,
  type MissionForm as MissionFormState,
  missionFromSavedConstellation,
  withDefaults,
} from './missionRequest';
import { PromptChips } from './PromptChips';
import { useBoard } from './store';
import { UsageNote } from './UsageMeter';

let nextKey = 1;

/** Whether a row's own first prompt shows: never one that continues a conversation (#645). */
const ownPrompt = (r: Row) => r.prompt !== null && !r.conversation;

/**
 * Start flights in several folders at once, with an optional first prompt and Claude options,
 * and save the set as a named launch to start again later (docs/SPEC.md, Launches). On Mission,
 * it starts a Flight Director on a goal instead (docs/SPEC.md, Flight Director).
 */
export function LaunchDialog({
  launches,
  initialFolder,
  initialFlights,
  initialKind,
  initialMission,
  onLaunched,
  onHelp,
  onOpenMoved,
  onSaveSettings,
  onClose,
}: {
  launches: LaunchApi;
  /** Saves Settings (a mission goal kept as a template). */
  onSaveSettings: (settings: Settings) => Promise<void> | void;
  /** A folder to start with, when opened from a Recent row. */
  initialFolder?: string | null;
  /** Flights to start with as rows, when opened from Save as launch... (#443). */
  initialFlights?: readonly FlightInfo[] | null;
  /** Open on Mission, from the Mission button or hotkey (#244). */
  initialKind?: 'flights' | 'mission';
  /** Open on Mission, filled in like a past one (Start a mission like this, #362). */
  initialMission?: CreateMissionRequest | null;
  onLaunched: (flights: FlightInfo[]) => void;
  /** Open the guide at a topic, over this dialog. */
  onHelp: (topic: HelpTopic) => void;
  /** Open a project moved from another computer (#688), over this dialog. */
  onOpenMoved: () => void;
  onClose: () => void;
}) {
  const [saved, setSaved] = useState<LaunchesState>({ launches: [] });
  // Until the saved launches load, saving would replace them with only the new one.
  const [loaded, setLoaded] = useState(false);
  const [current, setCurrent] = useState<string>('');
  const [rows, setRows] = useState<Row[]>([]);
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState('');
  const [model, setModel] = useState('');
  const [addDirs, setAddDirs] = useState<string[]>([]);
  const [chrome, setChrome] = useState(false);
  const [noMcp, setNoMcp] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  // Clone a repo... open in the dialog (#102).
  const [cloneOpen, setCloneOpen] = useState(false);
  // Each worktree row's repo branches, for its Branch and From suggestions (#246).
  const [branches, setBranches] = useState<Record<string, string[]>>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const r of rows) {
      if (!r.worktree || asked.current.has(r.repoPath)) continue;
      asked.current.add(r.repoPath);
      launches
        .branches(r.repoPath)
        .then((names) => setBranches((old) => ({ ...old, [r.repoPath]: names })))
        .catch(() => {});
    }
  }, [rows, launches]);
  // Each row's repo's open GitHub issues, for its Issue picker (#332); none without gh.
  const [issues, setIssues] = useState<Record<string, IssueList['issues']>>({});
  const askedIssues = useRef(new Set<string>());
  useEffect(() => {
    for (const r of rows) {
      if (askedIssues.current.has(r.repoPath)) continue;
      askedIssues.current.add(r.repoPath);
      launches
        .issues(r.repoPath)
        .then((list) => setIssues((old) => ({ ...old, [r.repoPath]: list })))
        .catch(() => {});
    }
  }, [rows, launches]);
  // Flights, or a Flight Director mission; the mission form keeps its own state, started from
  // `mission` (a new one, or a saved constellation) and replaced by bumping `missionKey`.
  const [kind, setKind] = useState<'flights' | 'mission'>('flights');
  const [mission, setMission] = useState<MissionFormState>(EMPTY_MISSION);
  const [missionKey, setMissionKey] = useState(0);
  const dialog = useDialogFocus<HTMLDivElement>();
  // Prompts that closing would not lose: the ones a saved launch was loaded with or saved with.
  const keptText = useRef<string[]>([]);
  // Whether the mission form holds a typed goal, instructions, or task (it keeps its own state).
  const missionUnsaved = useRef(false);
  const setMissionUnsaved = useCallback((unsaved: boolean) => {
    missionUnsaved.current = unsaved;
  }, []);
  const promptTexts = (which: readonly Row[]) => typedText([prompt, ...which.map((r) => r.prompt)]);

  // Esc and a click on the backdrop are easy to do by accident, so they ask before a typed goal
  // or prompt is lost. The Close button is deliberate and closes at once.
  const dismiss = () => {
    const unsaved = missionUnsaved.current || losesTypedText(promptTexts(rows), keptText.current);
    if (unsaved && !window.confirm('Close Launch and discard what you typed?')) return;
    onClose();
  };

  useEffect(() => {
    launches.get().then(
      (state) => {
        setSaved(state);
        setLoaded(true);
      },
      (err: unknown) => setError(errorText(err)),
    );
    // Recent folders are a shortcut; without them, Add folders... still works.
    launches.recent().then(
      (list) => setRecent(list.filter((f) => f.exists).map((f) => f.path)),
      () => {},
    );
  }, [launches]);

  const addPaths = (paths: readonly string[]) => {
    setRows((old) => {
      const next = [...old];
      for (const repoPath of paths) {
        if (next.some((r) => samePath(r.repoPath, repoPath))) continue;
        next.push({
          key: nextKey++,
          include: true,
          name: uniqueName(
            flightTitle(repoPath),
            next.map((r) => r.name),
          ),
          repoPath,
          color: FLIGHT_COLORS[next.length % FLIGHT_COLORS.length] as string,
          worktree: false,
          branch: '',
          base: '',
          prompt: null,
        });
      }
      return next;
    });
    // A new folder starts from its repo's defaults (Settings, Repos, #511): a worktree's From, and
    // the permission mode while none is chosen. Only a convenience: without them nothing changes.
    for (const repoPath of paths) {
      launches.repoDefaultsFor(repoPath).then(
        (own) => {
          setRows((old) => withRepoBase(old, repoPath, own.base));
          if (own.mode) setMode((old) => old || (own.mode as string));
        },
        () => undefined,
      );
    }
  };

  // Opened from a Recent row: start with that folder. Only on open, not on every render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: addPaths only sets state
  useEffect(() => {
    if (initialFolder) addPaths([initialFolder]);
  }, [initialFolder]);

  // Opened from Save as launch... (#443): start with those flights as rows, their shared options
  // from the first of them. Only on open. Flights a launch must not start are left out there.
  useEffect(() => {
    if (!initialFlights?.length) return;
    const loaded = rowsFromFlights(initialFlights, () => nextKey++);
    setKind('flights');
    setRows(loaded.rows);
    setPrompt(loaded.shared.prompt);
    setMode(loaded.shared.mode);
    setModel(loaded.shared.model);
    setAddDirs([...(loaded.shared.addDirs ?? [])]);
    setChrome(loaded.shared.chrome ?? false);
    setNoMcp(loaded.shared.noMcp ?? false);
  }, [initialFlights]);

  // Opened from the Mission button: start on a new mission. Only on open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: openMission and newMission only set state
  useEffect(() => {
    if (initialMission) openMission(formLikePast(initialMission, nextCrewKey));
    else if (initialKind === 'mission') openMission(newMission(null));
  }, [initialKind, initialMission]);

  const addFolders = async () => {
    setError(null);
    try {
      addPaths(await launches.pickFolders());
    } catch (err) {
      setError(errorText(err));
    }
  };

  /** A new mission's form, with the defaults from Settings. */
  const newMission = (repo: string | null) =>
    withDefaults({ ...EMPTY_MISSION, repo }, useBoard.getState().settings.missionDefaults);

  const openMission = (form: MissionFormState) => {
    setMission(form);
    setMissionKey((k) => k + 1);
    setKind('mission');
  };

  const load = (name: string) => {
    setCurrent(name);
    setError(null);
    setNote(null);
    const launch = saved.launches.find((l) => l.name === name);
    if (!launch) {
      keptText.current = [];
      setRows([]);
      setPrompt('');
      setMode('');
      setModel('');
      setAddDirs([]);
      setChrome(false);
      setNoMcp(false);
      setSaveName('');
      // On Mission, "New launch" is a new mission.
      if (kind === 'mission') openMission(newMission(null));
      return;
    }
    // A saved mission, or a constellation saved before missions (its crew written), opens on Mission.
    if (launch.mission) {
      openMission(formFromRequest(launch.mission, nextCrewKey));
      return;
    }
    if (launch.constellation) {
      openMission(missionFromSavedConstellation(launch, nextCrewKey));
      return;
    }
    // A saved launch of flights shows on Flights, whichever side was open.
    setKind('flights');
    const loaded = rowsFromLaunch(launch, () => nextKey++);
    keptText.current = typedText([loaded.shared.prompt, ...loaded.rows.map((r) => r.prompt)]);
    setRows(loaded.rows);
    setPrompt(loaded.shared.prompt);
    setMode(loaded.shared.mode);
    setModel(loaded.shared.model);
    setAddDirs([...(loaded.shared.addDirs ?? [])]);
    setChrome(loaded.shared.chrome ?? false);
    setNoMcp(loaded.shared.noMcp ?? false);
    setSaveName(launch.name);
  };

  const switchKind = (next: 'flights' | 'mission') => {
    setError(null);
    setNote(null);
    // A saved launch of the other kind stays as it is: saving or deleting from this side must not
    // replace it (#381).
    const loaded = saved.launches.find((l) => l.name === current);
    if (loaded && Boolean(loaded.mission || loaded.constellation) !== (next === 'mission')) {
      setCurrent('');
    }
    if (next === 'mission' && kind !== 'mission') {
      // The first folder, if any, is the obvious repo for the mission.
      openMission(newMission(rows[0]?.repoPath ?? null));
      return;
    }
    setKind(next);
  };

  const update = (key: number, change: Partial<Row>) =>
    setRows((old) => old.map((r) => (r.key === key ? { ...r, ...change } : r)));

  const templates = (which: readonly Row[]) =>
    templatesFrom(which, { prompt, mode, model, addDirs, chrome, noMcp });

  // Extra folders every flight may use (--add-dir), picked so the paths are absolute.
  const addExtraFolders = async () => {
    setError(null);
    try {
      const picked = await launches.pickFolders();
      setAddDirs((dirs) => [...dirs, ...picked.filter((p) => !dirs.includes(p))]);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const launch = async () => {
    setError(null);
    const chosen = rows.filter((r) => r.include);
    if (chosen.length === 0) {
      setError('Add a folder, or tick at least one flight.');
      return;
    }
    const t = templates(chosen);
    if (typeof t === 'string') {
      setError(t);
      return;
    }
    setBusy(true);
    try {
      const { started, failed } = await launches.start(startsFrom(chosen, t));
      onLaunched(started);
      if (failed.length === 0) {
        onClose();
        return;
      }
      // Keep the dialog for the ones that failed, unticking the ones that started so launching
      // again does not start them twice.
      const startedNames = new Set(started.map((f) => f.name?.toLowerCase()));
      setRows((old) =>
        old.map((r) =>
          startedNames.has(r.name.trim().toLowerCase()) ? { ...r, include: false } : r,
        ),
      );
      setError(notStartedNote(started.length, failed));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  // Save a mission under a name, replacing a saved launch of that name (step 7).
  const saveMission = async (name: string, mission: CreateMissionRequest): Promise<string> => {
    const parsed = SavedLaunch.safeParse({ name, flights: [], mission });
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'invalid mission');
    if (!loaded) {
      throw new Error(
        'Saved launches did not load, so saving now would replace them. Reopen Launch.',
      );
    }
    const others = saved.launches.filter(
      (l) => l.name.toLowerCase() !== parsed.data.name.toLowerCase(),
    );
    const next = {
      launches: [...others, parsed.data].sort((a, b) => a.name.localeCompare(b.name)),
    };
    await launches.put(next);
    setSaved(next);
    setCurrent(parsed.data.name);
    return `Saved "${parsed.data.name}". It is under Saved launches in the sidebar, one click to start.`;
  };

  const save = async () => {
    setError(null);
    setNote(null);
    const t = templates(rows);
    if (typeof t === 'string') {
      setError(t);
      return;
    }
    const parsed = SavedLaunch.safeParse({ name: saveName, flights: t });
    if (!parsed.success) {
      setError(
        rows.length === 0
          ? 'Add at least one folder before saving.'
          : (parsed.error.issues[0]?.message ?? 'invalid launch'),
      );
      return;
    }
    if (!loaded) {
      setError('Saved launches did not load, so saving now would replace them. Reopen Launch.');
      return;
    }
    const others = saved.launches.filter(
      (l) => l.name.toLowerCase() !== parsed.data.name.toLowerCase(),
    );
    const next = {
      launches: [...others, parsed.data].sort((a, b) => a.name.localeCompare(b.name)),
    };
    try {
      await launches.put(next);
      setSaved(next);
      setCurrent(parsed.data.name);
      keptText.current = promptTexts(rows);
      setNote(`Saved "${parsed.data.name}".`);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const remove = async () => {
    if (!current || !window.confirm(`Delete the saved launch "${current}"?`)) return;
    const next = { launches: saved.launches.filter((l) => l.name !== current) };
    try {
      await launches.put(next);
      setSaved(next);
      load('');
    } catch (err) {
      setError(errorText(err));
    }
  };

  const anyIssues = rows.some((r) => !r.conversation && (issues[r.repoPath] ?? []).length > 0);
  const included = rows.filter((r) => r.include).length;
  const recentToAdd = recent.filter((p) => !rows.some((r) => samePath(r.repoPath, p)));
  const onMission = kind === 'mission';
  const helpTopic: HelpTopic = onMission ? 'missions' : 'starting';

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog; the Close button does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: the Close button is the keyboard path
    <div className="switcher-backdrop" onClick={dismiss}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="settings launch"
        role="dialog"
        aria-modal="true"
        aria-label={onMission ? 'New mission' : 'Launch flights'}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') dismiss();
          if (e.key === 'Enter' && e.ctrlKey && !busy && !onMission) void launch();
        }}
      >
        <div className="hotkeys-head">
          <span>{onMission ? 'New mission' : 'Launch flights'}</span>
          <span className="head-actions">
            <button
              type="button"
              className="help-button"
              aria-label="How launches work"
              title="How launches, worktrees, and missions work"
              onClick={() => onHelp(helpTopic)}
            >
              ?
            </button>
            <button type="button" onClick={onClose}>
              Close
            </button>
          </span>
        </div>

        <section>
          <fieldset className="seg launch-mode">
            <legend className="sr-only">What to start</legend>
            <button
              type="button"
              aria-pressed={!onMission}
              className={!onMission ? 'on' : ''}
              title="Each folder becomes its own flight"
              onClick={() => switchKind('flights')}
            >
              Flights
            </button>
            <button
              type="button"
              aria-pressed={onMission}
              className={onMission ? 'on' : ''}
              title="Give a Flight Director a goal: it plans a crew of flights on one repo, runs them without collisions, and lands the result on your base branch"
              onClick={() => switchKind('mission')}
            >
              Mission
            </button>
          </fieldset>
          <p className="launch-tip" aria-live="polite">
            <span>{launchTip(onMission, rows.length)}</span>
            <button type="button" className="link-button" onClick={() => onHelp(helpTopic)}>
              More in the guide
            </button>
          </p>
          <div className="row">
            {/* Each tab lists its own kind of saved launch (#245). */}
            <label
              className="launch-pick"
              title={
                onMission
                  ? 'Load a saved mission to start or change it'
                  : 'Load a saved launch to start or change it'
              }
            >
              <span>{onMission ? 'Saved missions' : 'Saved launches'}</span>
              <select value={current} onChange={(e) => load(e.target.value)}>
                <option value="">{onMission ? 'New mission' : 'New launch'}</option>
                {saved.launches
                  .filter((l) => Boolean(l.mission || l.constellation) === onMission)
                  .map((l) => (
                    <option key={l.name} value={l.name}>
                      {onMission ? l.name : `${l.name} (${l.flights.length})`}
                    </option>
                  ))}
              </select>
            </label>
            {current && (
              <button type="button" title={`Delete the saved launch ${current}`} onClick={remove}>
                Delete
              </button>
            )}
            {!onMission && (
              <button
                type="button"
                title="Pick one or more folders; each becomes a flight"
                onClick={addFolders}
                data-pc-only
              >
                Add folders...
              </button>
            )}
            {!onMission && !cloneOpen && (
              <button
                type="button"
                title="Clone a repository from GitHub or another host into a new folder"
                onClick={() => setCloneOpen(true)}
                data-pc-only
              >
                Clone a repo...
              </button>
            )}
            {!onMission && (
              <button
                type="button"
                title="Set up a project that Move to another computer... packed on another PC"
                onClick={onOpenMoved}
                data-pc-only
              >
                Open a moved project...
              </button>
            )}
          </div>

          {!onMission && cloneOpen && (
            <CloneForm
              launches={launches}
              recent={recent}
              onCloned={(folder) => {
                setCloneOpen(false);
                addPaths([folder]);
              }}
              onClose={() => setCloneOpen(false)}
            />
          )}

          {!onMission && recentToAdd.length > 0 && (
            <div className="launch-recent">
              <span className="muted">Recent</span>
              {recentToAdd.map((p) => (
                <button key={p} type="button" title={`Add ${p}`} onClick={() => addPaths([p])}>
                  {flightTitle(p)}
                </button>
              ))}
            </div>
          )}

          {!onMission && rows.length === 0 && !cloneOpen && (
            <p className="muted launch-empty">
              No folders yet. Add folders, click a Recent one, or clone a repo.
            </p>
          )}

          {!onMission && rows.length > 0 && (
            <ul className="launch-rows">
              {rows.map((r) => (
                <li key={r.key}>
                  <div className="launch-row">
                    <input
                      type="checkbox"
                      checked={r.include}
                      aria-label={`Launch ${r.name}`}
                      title="Start this one when you press Launch"
                      onChange={(e) => update(r.key, { include: e.target.checked })}
                    />
                    <button
                      type="button"
                      className="swatch"
                      style={{ background: r.color }}
                      title="Accent color (click for the next one)"
                      aria-label={`Accent color for ${r.name}`}
                      onClick={() => {
                        const i = FLIGHT_COLORS.indexOf(r.color as (typeof FLIGHT_COLORS)[number]);
                        update(r.key, {
                          color: FLIGHT_COLORS[(i + 1) % FLIGHT_COLORS.length] as string,
                        });
                      }}
                    />
                    <div className="launch-folder">
                      <input
                        className="launch-name"
                        value={r.name}
                        aria-label="Flight name"
                        title="The flight name shown on the board, its tab, and toasts"
                        onChange={(e) => update(r.key, { name: e.target.value })}
                      />
                      <span className="launch-path" title={r.repoPath}>
                        {pathTail(r.repoPath)}
                      </span>
                    </div>
                    <select
                      className="launch-conversation"
                      value={r.conversation ?? ''}
                      aria-label={`Conversation for ${r.name}`}
                      title="Start a new conversation, or continue one Claude Code already has in this folder, from a terminal or VS Code too. A saved launch always starts new ones."
                      onChange={(e) =>
                        update(r.key, {
                          conversation: (e.target.value || undefined) as Row['conversation'],
                        })
                      }
                    >
                      <option value="">New conversation</option>
                      <option value="pick">Past conversation...</option>
                      <option value="latest">Most recent one</option>
                    </select>
                    <label
                      className="launch-wt"
                      title={
                        r.conversation
                          ? 'A new worktree has no past conversation to continue'
                          : 'Run this flight in its own git worktree'
                      }
                    >
                      <input
                        type="checkbox"
                        checked={r.worktree && !r.conversation}
                        disabled={r.conversation !== undefined}
                        onChange={(e) =>
                          update(r.key, {
                            worktree: e.target.checked,
                            branch: r.branch || branchFor(r.name),
                          })
                        }
                      />
                      Worktree
                    </label>
                    <button
                      type="button"
                      className={`launch-own ${ownPrompt(r) ? 'on' : ''}`}
                      aria-pressed={ownPrompt(r)}
                      disabled={r.conversation !== undefined}
                      title={
                        r.conversation
                          ? 'A flight that continues a conversation takes no first prompt'
                          : 'Give this flight its own first prompt instead of the shared one'
                      }
                      onClick={() => update(r.key, toggleOwnPrompt(r))}
                    >
                      Prompt
                    </button>
                    {!r.conversation && (issues[r.repoPath] ?? []).length > 0 && (
                      <select
                        className="launch-issue"
                        value=""
                        aria-label={`Work on an issue in ${r.name}`}
                        title="Pick an open GitHub issue: it becomes this flight's first prompt, and its worktree branch is issue-<number>"
                        onChange={(e) => {
                          const issue = issues[r.repoPath]?.find(
                            (i) => String(i.number) === e.target.value,
                          );
                          if (issue) update(r.key, fromIssue(issue));
                        }}
                      >
                        <option value="">Issue...</option>
                        {(issues[r.repoPath] ?? []).map((i) => (
                          <option key={i.number} value={i.number}>
                            #{i.number} {i.title}
                          </option>
                        ))}
                      </select>
                    )}
                    {/* Beside a row with the menu, one without keeps its place, so the columns line up. */}
                    {anyIssues && (r.conversation || !(issues[r.repoPath] ?? []).length) && (
                      <span className="launch-issue" />
                    )}
                    <button
                      type="button"
                      className="quiet small remove"
                      aria-label={`Remove ${r.name}`}
                      title="Take this row out of the launch"
                      onClick={() => setRows((old) => old.filter((x) => x.key !== r.key))}
                    >
                      {'×'}
                    </button>
                  </div>
                  {r.conversation && (
                    <p className="muted launch-conversation-note">
                      {r.conversation === 'pick'
                        ? "Claude Code lists this folder's past conversations in the flight's tile: choose one there. It gets no first prompt."
                        : 'Goes on with the newest conversation in this folder, even one another flight has open. It gets no first prompt.'}
                    </p>
                  )}
                  {r.worktree && !r.conversation && (
                    <div className="launch-wt-fields">
                      <label title="The worktree's branch: a new one is created, an existing one is checked out">
                        Branch
                        <input
                          value={r.branch}
                          list={`branches-${r.key}`}
                          onChange={(e) => update(r.key, { branch: e.target.value })}
                        />
                      </label>
                      <label title="Where a new branch starts: a branch, tag, or commit. Empty means the repo's current commit (HEAD).">
                        From
                        <input
                          value={r.base}
                          placeholder="HEAD"
                          list={`branches-${r.key}`}
                          onChange={(e) => update(r.key, { base: e.target.value })}
                        />
                      </label>
                      {/* The repo's branches to pick from; typing a tag or a commit still works. */}
                      <datalist id={`branches-${r.key}`}>
                        {(branches[r.repoPath] ?? []).map((b) => (
                          <option key={b} value={b} />
                        ))}
                      </datalist>
                      <span className="muted">
                        A new branch starts from here; an existing branch is checked out.
                      </span>
                    </div>
                  )}
                  {ownPrompt(r) && (
                    <PromptChips
                      onPick={(text) => update(r.key, { prompt: filledWith(r.prompt ?? '', text) })}
                    />
                  )}
                  {ownPrompt(r) && (
                    <label className="launch-own-prompt">
                      <span>{r.name}'s first prompt (instead of the shared one)</span>
                      <textarea
                        rows={2}
                        value={r.prompt ?? ''}
                        onChange={(e) => update(r.key, { prompt: e.target.value })}
                      />
                    </label>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {onMission ? (
          <MissionForm
            key={missionKey}
            launches={launches}
            initial={mission}
            savedAs={current}
            onSave={saveMission}
            onSaveSettings={onSaveSettings}
            recent={recent}
            onUnsavedText={setMissionUnsaved}
            onStarted={(director) => {
              onLaunched([director]);
              onClose();
            }}
          />
        ) : (
          <>
            <section>
              <PromptChips onPick={(text) => setPrompt((p) => filledWith(p, text))} />
              <label
                className="launch-field"
                title="Typed into each flight once Claude is ready, as if you had typed it. A flight with its own Prompt gets that instead. Leave it empty to start with a blank prompt."
              >
                <span>First prompt (optional)</span>
                <textarea
                  rows={3}
                  value={prompt}
                  placeholder="For example: Run the tests and fix what fails."
                  onChange={(e) => setPrompt(e.target.value)}
                />
              </label>
              <div className="row">
                <label
                  className="launch-field"
                  title="How much Claude may do without asking (claude --permission-mode). Your usual setting uses your Claude Code settings."
                >
                  <span>Permission mode</span>
                  <select value={mode} onChange={(e) => setMode(e.target.value)}>
                    {MODES.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label
                  className="launch-field"
                  title="The model for every flight in this launch (claude --model). Empty uses your default."
                >
                  <span>Model (optional)</span>
                  <input
                    value={model}
                    placeholder="opus, sonnet, ..."
                    onChange={(e) => setModel(e.target.value)}
                  />
                </label>
              </div>
              <div
                className="launch-field"
                title="Folders outside the flight's own that Claude may read and edit too (claude --add-dir)"
              >
                <span>Extra folders (optional)</span>
                {addDirs.map((dir) => (
                  <div className="row" key={dir}>
                    <span className="launch-path" title={dir}>
                      {dir}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${dir}`}
                      title="Stop giving Claude this folder"
                      onClick={() => setAddDirs((dirs) => dirs.filter((d) => d !== dir))}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <div className="row">
                  <button
                    type="button"
                    title="Pick folders Claude may use besides the flight's own"
                    onClick={() => void addExtraFolders()}
                    data-pc-only
                  >
                    Add extra folders...
                  </button>
                </div>
              </div>
              <label
                className="launch-wt launch-chrome"
                title="Lets every flight in this launch use your own Chrome through the Claude in Chrome extension, with your sign-ins (claude --chrome). Chrome and the extension must be installed and signed in."
              >
                <input
                  type="checkbox"
                  checked={chrome}
                  onChange={(e) => setChrome(e.target.checked)}
                />
                <span>Claude in Chrome</span>
              </label>
              <label
                className="launch-wt launch-chrome"
                title="Starts none of your own MCP servers for these flights, nor those of plugins or your claude.ai connectors (claude --strict-mcp-config), which saves their memory and start time. The flights cannot use those servers' tools. FlightDirector's own tools still work. Settings, Repos has the same choice for every flight in a repo."
              >
                <input
                  type="checkbox"
                  checked={noMcp}
                  onChange={(e) => setNoMcp(e.target.checked)}
                />
                <span>Start without your MCP servers (their tools can't be used)</span>
              </label>
            </section>

            <section className="dialog-foot">
              <UsageNote />
              <div className="row">
                <input
                  className="launch-save-name"
                  data-pc-only
                  value={saveName}
                  placeholder="Name to save as"
                  aria-label="Launch name"
                  title="Saved launches appear in the sidebar, one click to start"
                  onChange={(e) => setSaveName(e.target.value)}
                />
                <button
                  type="button"
                  title="Keep these rows and options under this name, to start again in one click"
                  onClick={save}
                  disabled={!saveName.trim()}
                  data-pc-only
                >
                  Save launch
                </button>
                <span className="spacer" />
                <button
                  type="button"
                  className="primary"
                  disabled={busy || included === 0}
                  onClick={launch}
                  title={
                    rows.length === 0
                      ? 'Add at least one folder first'
                      : included === 0
                        ? 'Tick at least one folder first'
                        : 'Start the ticked flights (Ctrl+Enter)'
                  }
                >
                  {busy ? 'Launching...' : `Launch ${included || ''}`.trim()}
                </button>
              </div>
              {error && <p className="error">{error}</p>}
              {note && <p className="muted">{note}</p>}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
