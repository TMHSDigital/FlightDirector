import {
  type AssistantLogEntry,
  assistantEnabled,
  CHANGELOG_URL,
  DEFAULT_MEMBER_CAP,
  DEFAULT_SLEEP_AFTER,
  DONATE_URL,
  errorText,
  type LaunchWorktree,
  type LegalFile,
  MAX_HANDS_OFF_FOLDERS,
  MAX_MEMBER_CAP,
  type PromptWait,
  SECURITY_URL,
  type Settings,
  type SleepAfter,
  SPONSOR_URL,
  SUPPORT_URL,
  signInText,
  TERMINAL_FONT_SIZE,
  terminalFontSize,
  UpdateStatus,
} from '@fd/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import markUrl from '../../../docs/brand/mark.svg';
import { AppsSettings } from './AppsSettings';
import { AssistantLevelSettings } from './AssistantLevelSettings';
import type { LogQuery } from './AssistantLogView';
import { AssistantLogView } from './AssistantLogView';
import { AssistantNotesSettings } from './AssistantNotesSettings';
import { AssistantTalkSettings } from './AssistantTalkSettings';
import { driving } from './assistantDrive';
import { DaemonErrorsList } from './DaemonErrorsList';
import type { AppsApi, LaunchApi, PhoneApi } from './daemon';
import { useDialogFocus } from './dialogFocus';
import { FlightPromptsSettings } from './FlightPromptsSettings';
import { HotkeysEditor } from './HotkeysEditor';
import { PROTECTED_MARK } from './handsOff';
import { LoggingSettings } from './LoggingSettings';
import { MODES } from './launchForm';
import { MissionTemplatesSettings } from './MissionTemplatesSettings';
import { PageNav, usePageTop } from './PageNav';
import { PhoneSettings } from './PhoneSettings';
import { QuickActionsSettings } from './QuickActionsSettings';
import { RemoteControlSettings } from './RemoteControlSettings';
import { RepoDefaultsSettings } from './RepoDefaultsSettings';
import { RestartAssistant } from './RestartAssistant';
import { RulesSettings } from './RulesSettings';
import { SettingsGroups } from './SettingsGroups';
import { signInTitle } from './SignInStatus';
import {
  labelText,
  type SettingsPage,
  searchSettings,
  settingsGroup,
  settingsSection,
  settingsStart,
} from './settingsSearch';
import { useBoard } from './store';
import { TraceViewer } from './TraceViewer';
import { relativeTime } from './time';
import { cleanWorktrees, confirmRemoveWorktree, removeCleanWorktrees } from './worktreeRemoval';

type MissionDefaults = NonNullable<Settings['missionDefaults']>;
type AssistantSettings = NonNullable<Settings['assistant']>;

export type { SettingsPage };

/**
 * A small settings area: version, updates, notifications, terminal font size, worktrees, mission
 * defaults, each repo's defaults, logs, the hotkeys, and About (licence, notices, support, donations).
 */
export function SettingsDialog({
  launches,
  onClose,
  onHelp,
  onSaveSettings,
  readAssistantLog,
  onAssistantLevel,
  onRestartAssistant,
  phone,
  apps,
  initialPage = 'last',
  initialSetting,
  onPage,
}: {
  /** Stop the Assistant and start it again, so its start settings apply now (#637). */
  onRestartAssistant: () => Promise<unknown>;
  /** Device access, for the Devices page. */
  phone: PhoneApi;
  /** Connected apps, for their page. */
  apps: AppsApi;
  launches: LaunchApi;
  onClose: () => void;
  /** The page shown first: the one last used, or Hotkeys for the palette's Change hotkeys. */
  initialPage?: SettingsPage | 'last';
  /** A setting on that page to show, by its label: one the command palette found. */
  initialSetting?: string | undefined;
  /** Called with each page the user goes to, so Settings opens there the next time. */
  onPage?: (page: SettingsPage) => void;
  /** Open the guide to the whole app (HelpDialog). */
  onHelp: () => void;
  onSaveSettings: (settings: Settings) => Promise<void>;
  /** The newest lines of the Assistant log, for Settings, Assistant. */
  readAssistantLog: (query?: LogQuery) => Promise<AssistantLogEntry[]>;
  /** The user's choice of the Assistant's level; its own route, never a settings save. */
  onAssistantLevel: (level: 'limited' | 'full') => void;
}) {
  const level = useBoard((s) => s.assistantLevel.level);
  const update = useBoard((s) => s.update);
  const settings = useBoard((s) => s.settings);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Every change saves at once; a refused one is said here, whatever page is showing.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const save = (next: Settings) => {
    setSaveError(null);
    const saved = onSaveSettings(next).then(
      () => true,
      (err: unknown) => {
        setSaveError(errorText(err));
        return false;
      },
    );
    saving.current = saved;
    return saved;
  };
  // The click that restarts it also ends typing in a box, which saves: the restart waits for that.
  const restartAssistant = () => saving.current.then(onRestartAssistant);
  const dialog = useDialogFocus<HTMLDivElement>();
  // Opened with no page asked for (the sidebar's Settings, the palette's), the search takes focus
  // after the dialog has (#526).
  const searchBox = useRef<HTMLInputElement>(null);
  const searchFirst = useRef(initialPage === 'last');
  useEffect(() => {
    if (searchFirst.current) searchBox.current?.focus();
  }, []);
  const setWorktreeRoot = (worktreeRoot: string | undefined) => {
    const { worktreeRoot: _old, ...rest } = settings;
    // The daemon lists worktrees under the saved root, so reload once the save has landed.
    void save(worktreeRoot ? { ...rest, worktreeRoot } : rest).then((saved) => {
      if (saved) loadTrees();
    });
  };
  const fontSize = terminalFontSize(settings);
  const setFontSize = (size: number) => {
    const { terminalFontSize: _old, ...rest } = settings;
    void save(size === TERMINAL_FONT_SIZE.default ? rest : { ...rest, terminalFontSize: size });
  };
  // Folders the Assistant reads but never acts on (#538).
  const handsOff = settings.assistant?.handsOff ?? [];
  const setHandsOff = (folders: string[]) =>
    saveAssistant({ handsOff: folders.length ? folders : undefined });
  const addHandsOff = async () => {
    const picked = await window.fd.pickFolder();
    if (typeof picked === 'string' && !handsOff.includes(picked))
      setHandsOff([...handsOff, picked]);
  };
  const chooseWorktreeRoot = async () => {
    const picked = await window.fd.pickFolder();
    if (typeof picked === 'string') setWorktreeRoot(picked);
  };
  const [busy, setBusy] = useState(false);
  // Each section is a page of its own, picked from the list on the left.
  const [page, setPage] = useState<SettingsPage>(() =>
    settingsStart(initialPage, useBoard.getState().layouts.settingsPage, driving()),
  );
  const group = settingsGroup(page);
  const pageBox = usePageTop(page);
  // Where the user was, for the next time: not where the Assistant looked.
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once for each page
  useEffect(() => {
    if (!driving()) onPage?.(page);
  }, [page]);
  // The search over every setting (#526), and the setting it last opened, to show it.
  const [search, setSearch] = useState('');
  const hits = useMemo(() => searchSettings(search), [search]);
  const [found, setFound] = useState<{ page: SettingsPage; label: string } | null>(() =>
    initialSetting === undefined ? null : { page, label: initialSetting },
  );
  const openFound = (where: SettingsPage, label: string) => {
    // Enter in the box opens the first result, which a click of window control's may not.
    if (settingsSection(where).protect && driving()) return;
    setPage(where);
    setSearch('');
    setFound({ page: where, label });
  };
  useEffect(() => {
    if (!found) return;
    const el =
      [
        ...document.querySelectorAll<HTMLElement>(
          `#settings-${found.page} :is(label, h4, button, legend)`,
        ),
      ].find((c) => {
        const own = c.matches('label') ? c.querySelector(':scope > span') : null;
        return labelText((own ?? c).textContent).startsWith(found.label);
      }) ??
      // A setting that is a page of its own: its tab is its heading.
      document.querySelector<HTMLElement>(`.page-tabs [data-page="${found.page}"]`);
    if (!el) return;
    el.scrollIntoView?.({ block: 'center' });
    el.classList.add('settings-found');
    const off = setTimeout(() => el.classList.remove('settings-found'), 2000);
    return () => {
      clearTimeout(off);
      el.classList.remove('settings-found');
    };
  }, [found]);
  const [message, setMessage] = useState<string | null>(null);
  // Mission defaults (docs/SPEC.md, Flight Director): typed fields save when they lose focus.
  const defaults: MissionDefaults = settings.missionDefaults ?? {};
  const [capText, setCapText] = useState(defaults.cap !== undefined ? String(defaults.cap) : '');
  const [capError, setCapError] = useState<string | null>(null);
  const [modelText, setModelText] = useState(defaults.model ?? '');
  const [assistantModel, setAssistantModel] = useState(settings.assistant?.model ?? '');
  // One of the Assistant's settings changed; unset ones are left out, as the schema wants.
  const saveAssistant = (change: Partial<AssistantSettings>) => {
    const next = { ...settings.assistant, ...change };
    for (const key of Object.keys(next) as (keyof AssistantSettings)[]) {
      if (next[key] === undefined) delete next[key];
    }
    const { assistant: _old, ...rest } = settings;
    void save(Object.keys(next).length ? { ...rest, assistant: next } : rest);
  };
  const setMissionDefault = (change: Partial<MissionDefaults>) => {
    const next = { ...defaults, ...change };
    for (const key of Object.keys(next) as (keyof MissionDefaults)[]) {
      if (next[key] === undefined) delete next[key];
    }
    const { missionDefaults: _old, ...rest } = settings;
    void save(Object.keys(next).length ? { ...rest, missionDefaults: next } : rest);
  };
  const [copied, setCopied] = useState<{ ok: boolean; text: string } | null>(null);
  // The daemon builds and redacts the report; the page only puts it on the clipboard.
  const recording = useBoard((s) => s.recording);
  const recordFailed = (err: unknown) =>
    setCopied({ ok: false, text: `Could not change the recording: ${errorText(err)}` });
  const record = () =>
    void launches.record().then((state) => useBoard.setState({ recording: state }), recordFailed);
  const stopRecording = () =>
    void launches
      .stopRecording()
      .then((state) => useBoard.setState({ recording: state }), recordFailed);
  // With the last recording's trace (#521); the foot stops asking once it is copied.
  const copyDiagnostics = (fromRecording = false) => {
    const until = fromRecording ? recording.last?.until : undefined;
    launches
      .diagnostics(fromRecording)
      .then((report) => navigator.clipboard.writeText(report))
      .then(() => {
        if (until !== undefined) useBoard.setState({ recordingCopied: until });
      })
      .then(
        () => setCopied({ ok: true, text: 'Copied. Paste it into your bug report.' }),
        (err: unknown) =>
          setCopied({
            ok: false,
            text: `Could not copy the diagnostics: ${errorText(err)}`,
          }),
      );
  };
  const [trees, setTrees] = useState<LaunchWorktree[] | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);

  const loadTrees = useCallback(() => {
    launches
      .worktrees()
      .then(setTrees, (err: unknown) =>
        setTreeError(`Could not list the worktrees: ${errorText(err)}`),
      );
  }, [launches]);
  useEffect(loadTrees, [loadTrees]);

  const removeTree = async (tree: LaunchWorktree) => {
    setTreeError(null);
    try {
      await confirmRemoveWorktree(tree, (force) => launches.removeLaunchWorktree(tree, force));
    } catch (err) {
      setTreeError(`Could not remove the worktree: ${errorText(err)}`);
    }
    loadTrees();
  };
  // Every clean worktree after one question; the ones with changes keep their own Remove (#364).
  const [treeNote, setTreeNote] = useState<string | null>(null);
  const removeClean = async () => {
    setTreeError(null);
    setTreeNote(null);
    const out = await removeCleanWorktrees(cleanWorktrees(trees ?? []), (tree) =>
      launches.removeLaunchWorktree(tree, false),
    );
    if (out) {
      const gone = `Removed ${out.removed} worktree${out.removed === 1 ? '' : 's'}.`;
      setTreeNote(out.kept.length ? `${gone} Kept: ${out.kept.join('; ')}.` : gone);
    }
    loadTrees();
  };

  const refresh = async (call: () => Promise<unknown>) => {
    setBusy(true);
    setMessage(null);
    try {
      const parsed = UpdateStatus.safeParse(await call());
      if (parsed.success) useBoard.setState({ update: parsed.data });
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await window.fd.installUpdate();
      // On success the app quits; a string is why it did not.
      if (typeof result === 'string' && result !== 'cancelled') setMessage(result);
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog; the Close button does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: the Close button is the keyboard path
    <div className="switcher-backdrop" onClick={onClose}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="settings paged"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="hotkeys-head">
          <span>Settings</span>
          <span className="head-actions">
            <button
              type="button"
              className="help-button"
              aria-label="How FlightDirector works"
              title="How FlightDirector works: flights, statuses, launches, missions, and hotkeys"
              onClick={onHelp}
            >
              ?
            </button>
            <button type="button" onClick={onClose}>
              Close
            </button>
          </span>
        </div>

        {saveError && (
          <p className="error" role="alert">
            {saveError}
          </p>
        )}
        <div className="paged-body">
          <div className="settings-side">
            <input
              ref={searchBox}
              type="search"
              className="settings-search"
              aria-label="Search settings"
              placeholder="Search settings"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                const first = hits[0];
                if (e.key === 'Enter' && first?.settings[0]) {
                  e.preventDefault();
                  openFound(first.page, first.settings[0]);
                } else if (e.key === 'Escape' && search) {
                  // Clears the search; the next Esc closes Settings.
                  e.stopPropagation();
                  setSearch('');
                }
              }}
            />
            {search.trim() ? (
              <ul className="settings-hits" aria-label="Settings found">
                {hits.length === 0 && <li className="muted">No setting matches.</li>}
                {hits.map((h) => (
                  <li key={h.page} className="settings-hits-page">
                    <span className="muted">{h.label}</span>
                    {h.settings.map((label) => (
                      <button
                        key={label}
                        type="button"
                        className="page-tab"
                        {...(h.protect ? { 'data-assistant-protected': '' } : {})}
                        onClick={() => openFound(h.page, label)}
                      >
                        {label}
                      </button>
                    ))}
                  </li>
                ))}
              </ul>
            ) : (
              <SettingsGroups current={group} onPick={setPage} />
            )}
          </div>
          <div className="settings-main">
            <PageNav
              across
              label={`${group.label}: pages`}
              idPrefix="settings-"
              pages={group.pages.map(settingsSection)}
              current={page}
              onPick={setPage}
            />
            <div className="page" ref={pageBox}>
              <section
                id="settings-notifications"
                role="tabpanel"
                hidden={page !== 'notifications'}
              >
                <h3>Notifications</h3>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={settings.toastOnDone === true}
                    onChange={(e) => {
                      const { toastOnDone: _old, ...rest } = settings;
                      void save(e.target.checked ? { ...rest, toastOnDone: true } : rest);
                    }}
                  />
                  Toast when a flight finishes while FlightDirector is not in front
                </label>
                <p className="muted">
                  A flight that needs you raises a toast while FlightDirector is not in front,
                  unless it is muted. This adds one for each finished run.
                </p>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={settings.toastOnPrFail === true}
                    onChange={(e) => {
                      const { toastOnPrFail: _old, ...rest } = settings;
                      void save(e.target.checked ? { ...rest, toastOnPrFail: true } : rest);
                    }}
                  />
                  Toast when a flight's pull request checks fail
                </label>
                <p className="muted">
                  Once, when checks that were running end in a failure, while FlightDirector is not
                  in front. It needs the GitHub CLI (gh), signed in.
                </p>
                <label className="row" {...PROTECTED_MARK}>
                  <input
                    type="checkbox"
                    checked={settings.askWindow !== false}
                    onChange={(e) => {
                      const { askWindow: _old, ...rest } = settings;
                      void save(e.target.checked ? rest : { ...rest, askWindow: false });
                    }}
                  />
                  Open a window when a flight or the Assistant asks you something
                </label>
                <p className="muted">
                  A flight's question, or something the Assistant needs your OK for, opens over the
                  board, one at a time. Answer later puts it away until something new asks; the
                  sidebar lists it under Waiting on you either way.
                </p>
              </section>

              <section id="settings-font" role="tabpanel" hidden={page !== 'font'}>
                <h3>Font size</h3>
                <p className="muted">
                  Font size in every tile, pop-out, diff, and file editor: {fontSize} px
                </p>
                <div className="row">
                  <button
                    type="button"
                    disabled={fontSize <= TERMINAL_FONT_SIZE.min}
                    onClick={() => setFontSize(fontSize - 1)}
                  >
                    Smaller
                  </button>
                  <button
                    type="button"
                    disabled={fontSize >= TERMINAL_FONT_SIZE.max}
                    onClick={() => setFontSize(fontSize + 1)}
                  >
                    Larger
                  </button>
                  {fontSize !== TERMINAL_FONT_SIZE.default && (
                    <button type="button" onClick={() => setFontSize(TERMINAL_FONT_SIZE.default)}>
                      Default
                    </button>
                  )}
                </div>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={settings.gpuTerminals !== false}
                    onChange={(e) => {
                      const { gpuTerminals: _old, ...rest } = settings;
                      void save(e.target.checked ? rest : { ...rest, gpuTerminals: false });
                    }}
                  />
                  <span>Draw terminals with the graphics card</span>
                </label>
                <p className="muted">
                  Takes much less of the CPU while flights work. Letters sit a little closer
                  together than without it. If the graphics card cannot do it, or stops, terminals
                  are drawn without it. A change applies at once.
                </p>
              </section>

              <section
                id="settings-hotkeys"
                role="tabpanel"
                hidden={page !== 'hotkeys'}
                // The keys that reach or stop the Assistant are the user's alone (window control).
                data-assistant-protected
              >
                <h3>Hotkeys</h3>
                <HotkeysEditor saveSettings={onSaveSettings} />
              </section>

              <section id="settings-worktrees" role="tabpanel" hidden={page !== 'worktrees'}>
                <h3>Worktrees</h3>
                <p className="muted source" title={settings.worktreeRoot}>
                  {settings.worktreeRoot
                    ? `Launch worktrees go in ${settings.worktreeRoot}`
                    : 'Launch worktrees go in a .flights folder beside each repo.'}
                </p>
                <div className="row">
                  <button
                    type="button"
                    title="Put new launch worktrees under one folder of your choice"
                    onClick={chooseWorktreeRoot}
                  >
                    Choose folder...
                  </button>
                  {settings.worktreeRoot && (
                    <button
                      type="button"
                      title="Put new launch worktrees in a .flights folder beside each repo again"
                      onClick={() => setWorktreeRoot(undefined)}
                    >
                      Beside each repo
                    </button>
                  )}
                </div>
                {!trees && !treeError && <p className="muted">Looking for launch worktrees...</p>}
                {trees && trees.length === 0 && (
                  <p className="muted">
                    No launch worktrees on disk in the repos of your flights and saved launches.
                  </p>
                )}
                {trees && cleanWorktrees(trees).length > 0 && (
                  <button
                    type="button"
                    title="Delete every worktree folder here that no running flight is in and that has no uncommitted changes, after one question. Their branches stay."
                    onClick={() => void removeClean()}
                  >
                    Remove clean worktrees ({cleanWorktrees(trees).length})
                  </button>
                )}
                {treeNote && <p className="muted">{treeNote}</p>}
                {trees && trees.length > 0 && (
                  <ul className="worktree-list">
                    {trees.map((tree) => (
                      <li key={tree.path}>
                        <span className="source" title={tree.path}>
                          {tree.path}
                        </span>
                        <span className="muted">
                          {tree.branch ?? 'detached'}
                          {tree.changes ? `, ${tree.changes} uncommitted` : ''}
                        </span>
                        <button
                          type="button"
                          disabled={tree.inUse}
                          title={
                            tree.inUse
                              ? 'A running flight is in this worktree'
                              : `Delete the worktree folder ${tree.path} (the branch stays)`
                          }
                          onClick={() => removeTree(tree)}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {treeError && <p className="error">{treeError}</p>}
              </section>

              <section id="settings-prompts" role="tabpanel" hidden={page !== 'prompts'}>
                <h3>Prompts</h3>
                <FlightPromptsSettings settings={settings} onSaveSettings={onSaveSettings} />
              </section>

              <section id="settings-missions" role="tabpanel" hidden={page !== 'missions'}>
                <h3>Missions</h3>
                <p className="muted">
                  What a new mission's Advanced settings start with. You can still change them per
                  mission.
                </p>
                <div className="row mission-defaults">
                  <label
                    title={`The most members a Flight Director may run at once, from 1 to ${MAX_MEMBER_CAP}. Empty uses ${DEFAULT_MEMBER_CAP}.`}
                  >
                    <span>Members at most</span>
                    <input
                      inputMode="numeric"
                      value={capText}
                      placeholder={String(DEFAULT_MEMBER_CAP)}
                      aria-describedby={capError ? 'settings-cap-error' : undefined}
                      onChange={(e) => {
                        setCapText(e.target.value);
                        setCapError(null);
                      }}
                      onBlur={() => {
                        const n = Number(capText);
                        if (capText.trim() === '') setMissionDefault({ cap: undefined });
                        else if (Number.isInteger(n) && n >= 1 && n <= MAX_MEMBER_CAP) {
                          setMissionDefault({ cap: n });
                        } else {
                          // Put back, and say why, instead of quietly (#654).
                          setCapError(
                            `${capText.trim()} is not a whole number from 1 to ${MAX_MEMBER_CAP}, so the cap stays as it was.`,
                          );
                          setCapText(defaults.cap !== undefined ? String(defaults.cap) : '');
                        }
                      }}
                    />
                  </label>
                  <label title="How much a mission's Director and members may do without asking. Anything that still needs approval comes to you as a card in the mission.">
                    <span>Permission mode</span>
                    <select
                      value={defaults.mode ?? ''}
                      onChange={(e) =>
                        setMissionDefault({
                          mode: (e.target.value || undefined) as MissionDefaults['mode'],
                        })
                      }
                    >
                      {MODES.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label title="The model a mission's Director and members use. Empty uses your Claude Code default.">
                    <span>Model</span>
                    <input
                      value={modelText}
                      maxLength={100}
                      placeholder="Your default"
                      onChange={(e) => setModelText(e.target.value)}
                      onBlur={() => setMissionDefault({ model: modelText.trim() || undefined })}
                    />
                  </label>
                </div>
                {capError && (
                  <p className="error" id="settings-cap-error" role="alert">
                    {capError}
                  </p>
                )}
                <MissionTemplatesSettings settings={settings} onSaveSettings={onSaveSettings} />
              </section>

              <section id="settings-repos" role="tabpanel" hidden={page !== 'repos'}>
                <h3>Repos</h3>
                <RepoDefaultsSettings launches={launches} shown={page === 'repos'} />
              </section>

              <section
                id="settings-rules"
                role="tabpanel"
                hidden={page !== 'rules'}
                // The user's own guard on every flight, the Assistant's included (#519).
                data-assistant-protected
              >
                <h3>Rules</h3>
                <RulesSettings settings={settings} onSaveSettings={onSaveSettings} />
              </section>

              <section
                id="settings-assistant"
                role="tabpanel"
                hidden={page !== 'assistant'}
                // Its own settings are the user's alone: window control refuses everything in here.
                data-assistant-protected
              >
                <h3>Assistant</h3>
                <RestartAssistant settings={settings} onRestart={restartAssistant} />
                <label className="row">
                  <input
                    type="checkbox"
                    checked={assistantEnabled(settings)}
                    // Only the switch changes: its level and quick actions stay as they are.
                    onChange={(e) =>
                      saveAssistant({ enabled: e.target.checked ? undefined : false })
                    }
                    data-assistant-protected
                  />
                  Run the Assistant
                </label>
                <p className="muted">
                  The Assistant is one more Claude Code session, pinned at the top of the flight
                  list, that you can ask about everything running in FlightDirector: what needs you,
                  what each flight did, how a mission is going. It starts with the app and keeps its
                  conversation. It uses no tokens while it waits for you. Turning it off stops it
                  and takes its row away.
                </p>
                <p className="muted">
                  It can start launches and missions, type prompts into flights that are waiting for
                  one, and stop flights. A start with a looser permission mode than yours, in a
                  whole drive, or in your home folder, and every close or worktree removal, comes to
                  you first, under Waiting on you. It cannot answer a permission, approve a plan, or
                  change a setting, unless you turn on Full.
                </p>
                <AssistantLevelSettings
                  level={level}
                  onLevel={onAssistantLevel}
                  agentCards={settings.assistant?.agentCards === true}
                  onAgentCards={(on) => saveAssistant({ agentCards: on || undefined })}
                />
                <h4>Its session</h4>
                <div className="row mission-defaults">
                  <label title="How much the Assistant's own Claude Code session may do without asking, in its own folder. It applies the next time the Assistant starts. Your usual setting uses your Claude Code settings.">
                    <span>Its permission mode</span>
                    <select
                      value={settings.assistant?.permissionMode ?? ''}
                      onChange={(e) =>
                        saveAssistant({
                          permissionMode: (e.target.value ||
                            undefined) as AssistantSettings['permissionMode'],
                        })
                      }
                    >
                      {MODES.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label title="The model the Assistant uses. Empty uses your Claude Code default. It applies the next time the Assistant starts.">
                    <span>Its model</span>
                    <input
                      value={assistantModel}
                      maxLength={100}
                      placeholder="Your default"
                      onChange={(e) => setAssistantModel(e.target.value)}
                      onBlur={() => saveAssistant({ model: assistantModel.trim() || undefined })}
                    />
                  </label>
                </div>
                <label
                  className="row"
                  title="Lets the Assistant's own Claude Code session use your Chrome through the Claude in Chrome extension, with your sign-ins (claude --chrome). It applies the next time the Assistant starts. Only you can change this."
                >
                  <input
                    type="checkbox"
                    checked={settings.assistant?.chrome === true}
                    onChange={(e) => saveAssistant({ chrome: e.target.checked || undefined })}
                    data-assistant-protected
                  />
                  Let it use Claude in Chrome
                </label>
                <AssistantNotesSettings
                  notes={settings.assistant?.notes ?? ''}
                  onSave={(notes) => saveAssistant({ notes })}
                />
                <AssistantTalkSettings
                  settings={settings}
                  onSave={(voice) => saveAssistant({ voice: voice || undefined })}
                />
                <RemoteControlSettings
                  key={settings.assistant?.remoteName ?? ''}
                  settings={settings}
                  saveAssistant={saveAssistant}
                />
                <h4>Hands off</h4>
                <p className="muted">
                  The Assistant reads the flights in these folders, and in folders inside them, but
                  never prompts, stops, closes, resumes, or starts one there, and never answers
                  their cards or moves their missions, in Full too. Keep a single flight to yourself
                  from its row menu.
                </p>
                {handsOff.length > 0 && (
                  <ul className="template-list">
                    {handsOff.map((folder) => (
                      <li key={folder}>
                        <span className="template-goal" title={folder}>
                          {folder}
                        </span>
                        <button
                          type="button"
                          title="Let the Assistant act on the flights in this folder again"
                          onClick={() => setHandsOff(handsOff.filter((f) => f !== folder))}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="row">
                  <button
                    type="button"
                    title="Keep the flights in a folder to yourself: the Assistant reads them but acts on none"
                    disabled={handsOff.length >= MAX_HANDS_OFF_FOLDERS}
                    onClick={addHandsOff}
                  >
                    Add folder...
                  </button>
                </div>
              </section>

              <section
                id="settings-actions"
                role="tabpanel"
                hidden={page !== 'actions'}
                data-assistant-protected
              >
                <h3>Quick actions</h3>
                <QuickActionsSettings settings={settings} onSaveSettings={onSaveSettings} />
              </section>

              <section
                id="settings-log"
                role="tabpanel"
                hidden={page !== 'log'}
                data-assistant-protected
              >
                <h3>Assistant log</h3>
                <AssistantLogView readLog={readAssistantLog} />
              </section>

              <section
                id="settings-phone"
                role="tabpanel"
                hidden={page !== 'phone'}
                // Who else controls the app is the user's alone to decide: window control refuses it.
                data-assistant-protected
              >
                <h3>Devices</h3>
                <PhoneSettings phone={phone} shown={page === 'phone'} />
              </section>

              <section
                id="settings-apps"
                role="tabpanel"
                hidden={page !== 'apps'}
                // Which programs may look in is the user's alone to decide.
                data-assistant-protected
              >
                <h3>Connected apps</h3>
                <AppsSettings api={apps} shown={page === 'apps'} />
              </section>

              <section
                id="settings-claude"
                role="tabpanel"
                hidden={page !== 'claude'}
                // Signing in is the user's alone (#482): window control refuses it.
                data-assistant-protected
              >
                <h3>Claude Code</h3>
                <SignInSettings onOpen={onClose} />
                <label className="row">
                  <input
                    type="checkbox"
                    checked={settings.usageStatusLine !== false}
                    onChange={(e) => {
                      const { usageStatusLine: _old, ...rest } = settings;
                      void save(e.target.checked ? rest : { ...rest, usageStatusLine: false });
                    }}
                  />
                  <span>Show the plan's usage</span>
                </label>
                <p className="muted">
                  Each flight started from now on gets a status line that tells FlightDirector how
                  much of your Claude plan's usage windows are used (5-hour, weekly, and a spend
                  limit if your plan has one), shown at the foot of the flight list, with a toast at
                  90%. It takes the place of your own status line inside flights. Claude Code
                  reports this for claude.ai plans only.
                </p>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={settings.lowPriority !== false}
                    onChange={(e) => {
                      const { lowPriority: _old, ...rest } = settings;
                      void save(e.target.checked ? rest : { ...rest, lowPriority: false });
                    }}
                  />
                  <span>Run what flights start at low priority</span>
                </label>
                <p className="muted">
                  Tests, builds, and scripts that a flight's commands start give way to your own
                  programs, on the CPU and on the disk, so the PC stays quick while flights work.
                  They take longer only while something else needs these. Claude Code and the
                  terminals keep their normal priority. A change applies at once.
                </p>
                <label className="row">
                  <span>Put idle flights to sleep</span>
                  <select
                    value={settings.sleepAfter ?? DEFAULT_SLEEP_AFTER}
                    onChange={(e) => {
                      const { sleepAfter: _old, ...rest } = settings;
                      const sleepAfter = e.target.value as SleepAfter;
                      void save(
                        sleepAfter === DEFAULT_SLEEP_AFTER ? rest : { ...rest, sleepAfter },
                      );
                    }}
                  >
                    <option value="30">After 30 minutes</option>
                    <option value="60">After 1 hour</option>
                    <option value="120">After 2 hours</option>
                    <option value="240">After 4 hours</option>
                    <option value="480">After 8 hours</option>
                    <option value="off">Never</option>
                  </select>
                </label>
                <p className="muted">
                  An idle flight keeps hundreds of megabytes of memory. After this long without use,
                  and in no tile on screen, its Claude Code ends and the flight stays in the list,
                  asleep. Open it, type to it, or prompt it, and it wakes with its conversation in a
                  few seconds. Flights that work, wait for you, or have something running never
                  sleep.
                </p>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={settings.sleepRemote === true}
                    disabled={settings.sleepAfter === 'off'}
                    onChange={(e) => {
                      const { sleepRemote: _old, ...rest } = settings;
                      void save(e.target.checked ? { ...rest, sleepRemote: true } : rest);
                    }}
                  />
                  <span>Also flights with Remote Control</span>
                </label>
                <p className="muted">
                  Asleep, a flight cannot be reached from claude.ai or the Claude app until it
                  wakes.
                </p>
                <label className="row">
                  <span>Keep a permission prompt waiting</span>
                  <select
                    value={settings.promptWait ?? ''}
                    onChange={(e) => {
                      const { promptWait: _old, ...rest } = settings;
                      const promptWait = e.target.value as PromptWait | '';
                      void save(promptWait ? { ...rest, promptWait } : rest);
                    }}
                  >
                    <option value="">Until I answer</option>
                    <option value="30">30 minutes</option>
                    <option value="10">10 minutes</option>
                    <option value="claude">Claude Code's own two minutes</option>
                  </select>
                </label>
                <p className="muted">
                  Claude Code blocks some calls by itself when nobody answers within two minutes:
                  some removals, and the call after three that auto mode blocked. FlightDirector
                  stops that countdown, so the prompt waits for you. With a time chosen, the call is
                  blocked when it is over. A change applies to the next prompt.
                </p>
              </section>

              <div className="settings-brand" hidden={page !== 'updates' && page !== 'about'}>
                <img src={markUrl} alt="" />
                <div>
                  <div className="wordmark">FLIGHT DIRECTOR</div>
                  <div className="version">Version {update?.current ?? '...'}</div>
                </div>
              </div>

              <section
                id="settings-updates"
                role="tabpanel"
                hidden={page !== 'updates'}
                // Restart to update quits the app and stops every flight: the user's alone, as Quit is.
                data-assistant-protected
              >
                <h3>Updates</h3>
                {update && !update.canInstall && (
                  <p className="muted">
                    Running from the repo; updates apply to the installed app.
                  </p>
                )}
                {update?.available ? (
                  <div className="update-ready">
                    <span>
                      Version <strong>{update.available.version}</strong> is ready, built{' '}
                      {relativeTime(Date.parse(update.available.builtAt))}.
                    </span>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !update.canInstall}
                      onClick={install}
                    >
                      Restart to update
                    </button>
                  </div>
                ) : (
                  // Up to date only once main has said so; before that it is still asking (#654).
                  <p className="muted">
                    {update ? (update.error ?? 'Up to date.') : 'Checking for updates...'}
                  </p>
                )}
                <p className="muted source">From {update?.source ?? 'GitHub Releases'}.</p>
                <div className="row">
                  <button
                    type="button"
                    disabled={busy}
                    title="Look for a newer release on GitHub"
                    onClick={() => refresh(window.fd.getUpdateStatus)}
                  >
                    Check now
                  </button>
                </div>
                {message && <p className="error">{message}</p>}
              </section>

              <section id="settings-logs" role="tabpanel" hidden={page !== 'logs'}>
                <h3>Logs</h3>
                <LoggingSettings
                  settings={settings}
                  onSaveSettings={onSaveSettings}
                  recording={recording}
                  onRecord={record}
                  onStopRecording={stopRecording}
                  onCopyRecording={() => copyDiagnostics(true)}
                  onDeleteTraces={launches.deleteTraces}
                />
                <DaemonErrorsList shown={page === 'logs'} read={launches.seenDaemonErrors} />
                <TraceViewer readTrace={launches.trace} readDaemonLog={launches.daemonLog} />
                <p className="muted">
                  The daemon's messages and errors are kept in daemon.log. For a bug report, copy
                  the diagnostics instead: versions, counts, and the last daemon errors, with folder
                  paths, names, and tokens removed.
                </p>
                <div className="row">
                  <button
                    type="button"
                    title="Open the folder with daemon.log, useful when something goes wrong"
                    onClick={() => window.fd.openLogs()}
                  >
                    Open logs folder
                  </button>
                  <button
                    type="button"
                    title="Put a short report on the clipboard to paste into a bug report. Paths, repo, branch, flight, and mission names, and tokens are replaced by placeholders."
                    onClick={() => copyDiagnostics()}
                  >
                    Copy diagnostics
                  </button>
                  <button
                    type="button"
                    title="Open SUPPORT.md on GitHub in your browser: where to ask a question or report a bug, and what to include. Support is best effort."
                    onClick={() => window.fd.openExternal(SUPPORT_URL)}
                  >
                    Support page
                  </button>
                  <button
                    type="button"
                    title="Write a bug report or an idea here, then open it on GitHub's new-issue page to submit it"
                    onClick={() => useBoard.getState().openFeedback()}
                  >
                    Send feedback...
                  </button>
                  {copied && (
                    <span className={copied.ok ? 'muted' : 'error'} role="status">
                      {copied.text}
                    </span>
                  )}
                </div>
              </section>

              <section id="settings-about" role="tabpanel" hidden={page !== 'about'}>
                <AboutPage />
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Settings, About: what the licence allows, the licence and notices files from the install
 * folder, and links to the changelog, support, security, and donations (#274).
 */
export function AboutPage() {
  const [note, setNote] = useState<string | null>(null);
  const open = async (file: LegalFile) => {
    const opened = await window.fd.openLegal(file).catch(() => false);
    setNote(opened === true ? null : 'These files are in the installed app only.');
  };
  return (
    <>
      <h3>About</h3>
      <p className="muted">
        FlightDirector is source-available under the PolyForm Strict License, with added
        permissions: use it as a tool for any work, commercial included. You may not share builds,
        change or build on it, or put it in another product.
      </p>
      <div className="row">
        <button
          type="button"
          title="Open LICENSE.md from the install folder"
          onClick={() => void open('licence')}
        >
          License
        </button>
        <button
          type="button"
          title="Open THIRD-PARTY-NOTICES.txt: the licenses of the software FlightDirector ships with"
          onClick={() => void open('notices')}
        >
          Third-party notices
        </button>
        <button
          type="button"
          title="Open CHANGELOG.md on GitHub: what changed in each version"
          onClick={() => window.fd.openExternal(CHANGELOG_URL)}
        >
          Changelog
        </button>
      </div>
      {note && (
        <p className="muted" role="status">
          {note}
        </p>
      )}
      <h4>Help and security</h4>
      <div className="row">
        <button
          type="button"
          title="Open SUPPORT.md on GitHub: where to ask a question or report a bug"
          onClick={() => window.fd.openExternal(SUPPORT_URL)}
        >
          Support page
        </button>
        <button
          type="button"
          title="Open SECURITY.md on GitHub: how to report a security problem privately"
          onClick={() => window.fd.openExternal(SECURITY_URL)}
        >
          Report a security problem
        </button>
      </div>
      <h4>Support the project</h4>
      <p className="muted">FlightDirector is free and funded by donations.</p>
      <div className="row">
        <button
          type="button"
          title="Open GitHub Sponsors in your browser"
          onClick={() => window.fd.openExternal(SPONSOR_URL)}
        >
          GitHub Sponsors
        </button>
        <button
          type="button"
          title="Open Buy Me a Coffee in your browser"
          onClick={() => window.fd.openExternal(DONATE_URL)}
        >
          Buy Me a Coffee
        </button>
      </div>
    </>
  );
}

/**
 * Claude Code's sign-in (docs/SPEC.md, Signing in): what Claude Code says about it, and Sign in,
 * which runs Claude Code's own sign-in in a tile. FlightDirector never sees a token.
 */
function SignInSettings({ onOpen }: { onOpen: () => void }) {
  const state = useBoard((s) => s.signIn);
  const now = Date.now();
  const status = !state.known
    ? 'Not known: Claude Code was not found, or did not say.'
    : `${signInText(state, now)}${state.method ? `, with ${state.method}` : ''}.`;
  return (
    <>
      <p className="muted">
        Flights use Claude Code's own sign-in. Sign in runs <code>claude auth login</code> in a
        tile, so the browser step and any code are Claude Code's; FlightDirector never reads or
        keeps a token.
      </p>
      <div className="row">
        <span title={state.known ? signInTitle(state, now) : undefined}>{status}</span>
        <button
          type="button"
          onClick={() => {
            onOpen();
            useBoard.getState().openSignIn();
          }}
        >
          Sign in to Claude Code
        </button>
      </div>
    </>
  );
}
