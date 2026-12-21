import {
  type CreateMissionRequest,
  DEFAULT_MEMBER_CAP,
  errorText,
  type FlightInfo,
  MAX_MEMBER_CAP,
  type MissionTemplate,
  missionName,
  missionTemplates,
  type RepoDefaults,
  type RepoMissionDefaults,
  type Settings,
} from '@fd/shared';
import { useEffect, useRef, useState } from 'react';
import type { LaunchApi } from './daemon';
import { losesTypedText, MODES, typedText } from './launchForm';
import { flightTitle } from './layout';
import {
  type CrewRow,
  type MissionForm as Form,
  missionRequest,
  missionTexts,
  type RepoFill,
  repoFillOf,
  repoStart,
  withoutRepoFill,
  withRepoDefaults,
  withTemplate,
} from './missionRequest';
import { useBoard } from './store';

let nextKey = 1;
export const nextCrewKey = () => nextKey++;

/**
 * The Launch dialog on Mission (docs/SPEC.md, Flight Director, step 1): a repo and a goal start
 * a Flight Director, who plans the crew; Advanced holds the rest, including writing the crew
 * yourself.
 */
export function MissionForm({
  launches,
  initial,
  savedAs,
  onSave,
  onSaveSettings,
  recent,
  onStarted,
  onUnsavedText,
}: {
  launches: LaunchApi;
  initial: Form;
  /** The saved launch it was opened from, if any: the name to save under again. */
  savedAs?: string;
  /** Save the mission under a name; resolves to what to tell the user, and rejects if not saved. */
  onSave: (name: string, mission: CreateMissionRequest) => Promise<string>;
  /** Saves Settings, for "Save as template". */
  onSaveSettings: (settings: Settings) => Promise<void> | void;
  /** Recent folders, for one-click repo choice. */
  recent: readonly string[];
  /** The mission started; its Director flight is shown. */
  onStarted: (director: FlightInfo) => void;
  /** Whether closing now would lose a typed goal, instructions, or task. Must be a stable function. */
  onUnsavedText: (unsaved: boolean) => void;
}) {
  const [f, setF] = useState<Form>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [saveName, setSaveName] = useState(savedAs ?? '');
  const set = (change: Partial<Form>) => setF((old) => ({ ...old, ...change }));
  const settings = useBoard((s) => s.settings);
  const templates = missionTemplates(settings);
  const goalBox = useRef<HTMLTextAreaElement>(null);
  // "Save as template": the name being typed, or null while closed.
  const [templateName, setTemplateName] = useState<string | null>(null);
  const [filledFrom, setFilledFrom] = useState<string | null>(null);
  /** What the last repo's start put in the form, taken out again when another repo is picked. */
  const repoFill = useRef<RepoFill>({});

  // Text that closing would not lose: what the form opened with, what the repo's last mission
  // filled in, and what was saved. A goal that is still a template is not typed either.
  const kept = useRef(missionTexts(initial));
  const unsavedText = losesTypedText(missionTexts(f), [
    ...kept.current,
    ...typedText(templates.map((t) => t.goal)),
  ]);
  useEffect(() => {
    onUnsavedText(unsavedText);
  }, [unsavedText, onUnsavedText]);
  // Switching to Flights drops this form and its text with it.
  useEffect(() => () => onUnsavedText(false), [onUnsavedText]);

  // A new mission starts from the repo's own defaults (Settings, Repos, #511) and what the last
  // one in its repo used. A saved mission keeps its own.
  const repo = f.repo;
  const fresh = !savedAs;
  // The repo has standing instructions for its Director: the daemon adds them to the brief.
  const [standingFor, setStandingFor] = useState<string | null>(null);
  useEffect(() => {
    if (!repo || !fresh) return;
    let live = true;
    // Each only a convenience: without them the form keeps the Settings defaults.
    void Promise.all([
      launches.missionRepoDefaults(repo).catch(() => ({})),
      launches.repoDefaultsFor(repo).catch(() => ({})),
    ]).then(([last, own]: [RepoMissionDefaults, RepoDefaults]) => {
      if (!live) return;
      kept.current = [...kept.current, ...typedText([last.instructions])];
      setStandingFor(own.instructions ? repo : null);
      setF((old) => {
        if (old.repo !== repo) return old;
        const defaults = useBoard.getState().settings.missionDefaults;
        // What another repo filled in before goes first, unless the user changed it (#577).
        const cleared = withoutRepoFill(old, repoFill.current, defaults);
        const next = withRepoDefaults(cleared, repoStart(last, own), defaults);
        repoFill.current = repoFillOf(cleared, next);
        if (next !== cleared) setFilledFrom(repo);
        return next;
      });
    });
    return () => {
      live = false;
    };
  }, [repo, fresh, launches]);

  const applyTemplate = (t: MissionTemplate) => {
    const typed = f.goal.trim();
    const isTemplate = templates.some((x) => x.goal.trim() === typed);
    if (typed && !isTemplate && !window.confirm(`Replace the goal you typed with "${t.name}"?`)) {
      return;
    }
    set({ goal: t.goal });
    // Ready to finish or change it; a template with a blank first line starts there.
    requestAnimationFrame(() => {
      const box = goalBox.current;
      if (!box) return;
      box.focus();
      const firstLine = t.goal.indexOf('\n');
      const at = firstLine > 0 && t.goal[firstLine - 1] === ' ' ? firstLine : t.goal.length;
      box.setSelectionRange(at, at);
    });
  };

  const saveTemplate = async () => {
    const made = withTemplate(settings.missionTemplates ?? [], {
      name: templateName ?? '',
      goal: f.goal,
    });
    if (typeof made === 'string') {
      setError(made);
      return;
    }
    setError(null);
    try {
      await onSaveSettings({ ...settings, missionTemplates: made });
      setNote(
        `Saved the template "${(templateName ?? '').trim()}". Change or delete it in Settings.`,
      );
      setTemplateName(null);
    } catch (err) {
      setError(errorText(err));
    }
  };
  const goalIsTemplate = templates.some((t) => t.goal.trim() === f.goal.trim());
  const setCrew = (key: number, change: Partial<CrewRow>) =>
    setF((old) => ({
      ...old,
      crew: old.crew.map((m) => (m.key === key ? { ...m, ...change } : m)),
    }));

  const chooseRepo = async () => {
    setError(null);
    try {
      const [picked] = await launches.pickFolders();
      if (picked) set({ repo: picked });
    } catch (err) {
      setError(errorText(err));
    }
  };

  const addMember = () =>
    setF((old) => ({
      ...old,
      writeCrew: true,
      crew: [
        ...old.crew,
        { key: nextCrewKey(), name: `member ${old.crew.length + 1}`, task: '', owns: '' },
      ],
    }));

  const start = async () => {
    setError(null);
    const body = missionRequest(f);
    if (typeof body === 'string') {
      setError(body);
      return;
    }
    setBusy(true);
    try {
      const { director } = await launches.startMission(body);
      onStarted(director);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setError(null);
    setNote(null);
    const body = missionRequest(f);
    if (typeof body === 'string') {
      setError(body);
      return;
    }
    try {
      const saved = await onSave(saveName.trim(), body);
      kept.current = [...kept.current, ...missionTexts(f)];
      setNote(saved);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const namePlaceholder = f.goal.trim() ? missionName(f.goal) : 'From the goal';
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter starts it; the Start mission button is the main path
    <div
      className="mission-form"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.ctrlKey && !busy) {
          e.stopPropagation();
          void start();
        }
      }}
    >
      <section>
        <div className="launch-field">
          <span>Repo</span>
          {f.repo ? (
            <div className="row">
              <span className="launch-path" title={f.repo}>
                {f.repo}
              </span>
              <button type="button" title="Pick another repo" onClick={() => void chooseRepo()}>
                Change...
              </button>
            </div>
          ) : (
            <div className="row">
              <button
                type="button"
                title="Pick the git repo the mission works on"
                onClick={() => void chooseRepo()}
              >
                Choose repo...
              </button>
              {recent.slice(0, 4).map((p) => (
                <button key={p} type="button" title={`Use ${p}`} onClick={() => set({ repo: p })}>
                  {flightTitle(p)}
                </button>
              ))}
            </div>
          )}
        </div>
        {filledFrom === f.repo && fresh && (
          <p className="muted mission-filled">
            Advanced starts from this repo's saved defaults or your last mission in it.
          </p>
        )}
        {standingFor === f.repo && fresh && (
          <p className="muted mission-filled">
            The Director also gets your standing instructions for this repo, from Settings, Repos.
          </p>
        )}
        {templates.length > 0 && (
          // biome-ignore lint/a11y/useSemanticElements: a labelled row of buttons, not a form fieldset
          <div className="mission-templates" role="group" aria-label="Goal templates">
            <span className="muted">Start from</span>
            {templates.map((t) => (
              <button
                key={`${t.id ?? 'own'}:${t.name}`}
                type="button"
                title={t.goal}
                onClick={() => applyTemplate(t)}
              >
                {t.name}
              </button>
            ))}
          </div>
        )}
        <label
          className="launch-field"
          title="Say what you want done, in plain words. The Flight Director reads the repo, plans a crew, and shows you the plan before anything starts."
        >
          <span>Goal</span>
          <textarea
            ref={goalBox}
            rows={4}
            value={f.goal}
            placeholder="For example: Add refunds: an API endpoint, a form on the order page, and docs for both."
            onChange={(e) => set({ goal: e.target.value })}
          />
        </label>
        {f.goal.trim() !== '' &&
          !goalIsTemplate &&
          (templateName === null ? (
            <button
              type="button"
              className="link-button"
              title="Keep this goal as a template, to pick it with one click next time"
              onClick={() => setTemplateName('')}
            >
              Save as template
            </button>
          ) : (
            <div className="row">
              <input
                value={templateName}
                maxLength={40}
                aria-label="Template name"
                placeholder="Name on the chip"
                // biome-ignore lint/a11y/noAutofocus: opened on request, ready to type
                autoFocus
                onChange={(e) => setTemplateName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.stopPropagation();
                    void saveTemplate();
                  }
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setTemplateName(null);
                  }
                }}
              />
              <button type="button" onClick={() => void saveTemplate()}>
                Save template
              </button>
              <button type="button" onClick={() => setTemplateName(null)}>
                Cancel
              </button>
            </div>
          ))}
      </section>

      <section>
        <details className="launch-advanced">
          <summary title="Base branch, permission mode, model, crew size, tests, and writing the crew yourself">
            Advanced
          </summary>
          <div className="row">
            <label
              className="launch-field"
              title="Names the mission in the sidebar and its branches: constellation/<name>/landing for the Director, constellation/<name>/<member> for each member"
            >
              <span>Mission name</span>
              <input
                value={f.name}
                placeholder={namePlaceholder}
                onChange={(e) => set({ name: e.target.value })}
              />
            </label>
            <label
              className="launch-field"
              title="Where every member starts and where the finished work lands, fast-forward only. Your checkout of it is only moved when it has no uncommitted changes."
            >
              <span>Base branch</span>
              <input
                value={f.base}
                placeholder="The branch the repo has checked out"
                onChange={(e) => set({ base: e.target.value })}
              />
            </label>
          </div>
          <div className="row">
            <label
              className="launch-field"
              title="How much the Director and every member may do without asking (claude --permission-mode). Anything that still needs approval comes to you as a card in the mission."
            >
              <span>Permission mode</span>
              <select value={f.mode} onChange={(e) => set({ mode: e.target.value })}>
                {MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label
              className="launch-field"
              title="The model for the Director and every member (claude --model). Empty uses your default."
            >
              <span>Model</span>
              <input
                value={f.model}
                placeholder="opus, sonnet, ..."
                onChange={(e) => set({ model: e.target.value })}
              />
            </label>
          </div>
          <div className="row">
            <label
              className="launch-field"
              title={`The most members the Director may run at once, from 1 to ${MAX_MEMBER_CAP}. It picks as few as the goal needs.`}
            >
              <span>Members at most</span>
              <input
                inputMode="numeric"
                value={f.cap}
                placeholder={String(DEFAULT_MEMBER_CAP)}
                onChange={(e) => set({ cap: e.target.value })}
              />
            </label>
            <label
              className="launch-field"
              title="How the Director checks the merged work before it lands, for example pnpm test. Empty: it works out how the repo tests itself."
            >
              <span>Test command</span>
              <input
                value={f.testCommand}
                placeholder="Found from the repo"
                onChange={(e) => set({ testCommand: e.target.value })}
              />
            </label>
          </div>
          <label
            className="launch-field"
            title="Anything else the Director should know: constraints, style, what to leave alone"
          >
            <span>Instructions for the Director</span>
            <textarea
              rows={2}
              value={f.instructions}
              placeholder="For example: Keep the public API unchanged."
              onChange={(e) => set({ instructions: e.target.value })}
            />
          </label>
          <label
            className="launch-check"
            title="The Director must record a check (what it ran on its branch's final commit, and what it showed) before it can land. FlightDirector never runs the tests itself."
          >
            <input
              type="checkbox"
              checked={f.requireCheck}
              onChange={(e) => set({ requireCheck: e.target.checked })}
            />
            Require a recorded check before landing
          </label>
          <label
            className="launch-check"
            title="Skip planning: you say who does what, and the Director starts this crew as it is"
          >
            <input
              type="checkbox"
              checked={f.writeCrew}
              onChange={(e) =>
                e.target.checked && f.crew.length === 0
                  ? addMember()
                  : set({ writeCrew: e.target.checked })
              }
            />
            Write the crew yourself
          </label>
          {f.writeCrew && (
            <ul className="crew-rows">
              {f.crew.map((m) => (
                <li key={m.key}>
                  <div className="row">
                    <input
                      className="launch-name"
                      aria-label="Member name"
                      title="The member's name: on the board, in its branch, and how the others refer to it"
                      value={m.name}
                      onChange={(e) => setCrew(m.key, { name: e.target.value })}
                    />
                    <input
                      className="crew-owns"
                      aria-label={`Files ${m.name} owns`}
                      title="The files, folders, or globs this member owns, comma separated (for example src/api/**, docs). Other members' edits to them are refused."
                      placeholder="Files it owns, e.g. src/api/**, docs"
                      value={m.owns}
                      onChange={(e) => setCrew(m.key, { owns: e.target.value })}
                    />
                    <button
                      type="button"
                      className="remove"
                      aria-label={`Remove ${m.name}`}
                      title="Take this member out of the crew"
                      onClick={() =>
                        setF((old) => ({ ...old, crew: old.crew.filter((x) => x.key !== m.key) }))
                      }
                    >
                      x
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    aria-label={`${m.name}'s task`}
                    title="What this member does. It starts with the member brief (commit as you go, stay in your files), then this."
                    placeholder="What this member does"
                    value={m.task}
                    onChange={(e) => setCrew(m.key, { task: e.target.value })}
                  />
                </li>
              ))}
              <li>
                <button type="button" title="Add another member to the crew" onClick={addMember}>
                  Add member
                </button>
              </li>
            </ul>
          )}
        </details>
      </section>

      <section className="dialog-foot">
        <div className="row">
          <input
            className="launch-save-name"
            value={saveName}
            placeholder="Name to save as"
            aria-label="Mission name to save as"
            title="Saved missions appear under Saved launches in the sidebar, one click to start again"
            onChange={(e) => setSaveName(e.target.value)}
          />
          <button
            type="button"
            title="Keep this repo, goal, and Advanced settings under this name, to start again in one click"
            disabled={!saveName.trim()}
            onClick={() => void save()}
          >
            Save mission
          </button>
          <span className="spacer" />
          <button
            type="button"
            className="primary"
            disabled={busy || !f.repo}
            title="Start the Flight Director on this goal (Ctrl+Enter). It shows you its plan before any member starts."
            onClick={() => void start()}
          >
            {busy ? 'Starting...' : 'Start mission'}
          </button>
        </div>
        {error && <p className="error">{error}</p>}
        {note && <p className="muted">{note}</p>}
      </section>
    </div>
  );
}
