import {
  BranchName,
  errorText,
  MAX_MEMBER_CAP,
  MAX_REPO_INSTRUCTIONS,
  MAX_REPO_SETUP,
  MAX_REPO_TEST_COMMAND,
  MAX_WORKTREE_FILES,
  PERMISSION_MODES,
  type RepoDefaults,
  type RepoDefaultsList,
  WorktreeFile,
} from '@fd/shared';
import { useCallback, useEffect, useState } from 'react';
import type { LaunchApi } from './daemon';
import { MODES, samePath } from './launchForm';

/** One repo's defaults as typed in Settings, Repos: every field a string, empty for unset. */
export interface RepoForm {
  base: string;
  worktreeRoot: string;
  testCommand: string;
  cap: string;
  mode: string;
  instructions: string;
  /** One path a line. */
  copyFiles: string;
  setup: string;
  noMcp: boolean;
}

/** The form for a repo's saved defaults. */
export function repoForm(d: RepoDefaults): RepoForm {
  return {
    base: d.base ?? '',
    worktreeRoot: d.worktreeRoot ?? '',
    testCommand: d.testCommand ?? '',
    cap: d.cap !== undefined ? String(d.cap) : '',
    mode: d.mode ?? '',
    instructions: d.instructions ?? '',
    copyFiles: d.copyFiles?.join('\n') ?? '',
    setup: d.setup ?? '',
    noMcp: d.noMcp ?? false,
  };
}

/** The defaults the form says, or a message saying what to fix. Empty fields are left out. */
export function repoDefaultsFrom(f: RepoForm): RepoDefaults | string {
  const base = f.base.trim();
  if (base && !BranchName.safeParse(base).success) return `${base} is not a valid branch name.`;
  const testCommand = f.testCommand.trim();
  if (testCommand.length > MAX_REPO_TEST_COMMAND) {
    return `A test command is at most ${MAX_REPO_TEST_COMMAND} characters.`;
  }
  let cap: number | undefined;
  if (f.cap.trim()) {
    cap = Number(f.cap);
    if (!Number.isInteger(cap) || cap < 1 || cap > MAX_MEMBER_CAP) {
      return `Members at most is a whole number from 1 to ${MAX_MEMBER_CAP}.`;
    }
  }
  const mode = PERMISSION_MODES.find((m) => m === f.mode);
  const instructions = f.instructions.trim();
  if (instructions.length > MAX_REPO_INSTRUCTIONS) {
    return `Instructions are at most ${MAX_REPO_INSTRUCTIONS} characters.`;
  }
  // A leading ./ or a trailing slash says nothing, so it is not a mistake to correct.
  const copyFiles = f.copyFiles
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^\.[\\/]/, '')
        .replace(/[\\/]+$/, ''),
    )
    .filter(Boolean);
  if (copyFiles.length > MAX_WORKTREE_FILES) {
    return `At most ${MAX_WORKTREE_FILES} files or folders are copied into new worktrees.`;
  }
  const bad = copyFiles.find((p) => !WorktreeFile.safeParse(p).success);
  if (bad !== undefined) {
    return `${bad} cannot be copied: list files or folders by their path inside the repo, not in .git, with no .. or wildcards.`;
  }
  const setup = f.setup.trim();
  if (setup.length > MAX_REPO_SETUP) {
    return `A setup step is at most ${MAX_REPO_SETUP} characters.`;
  }
  return {
    ...(base ? { base } : {}),
    ...(f.worktreeRoot ? { worktreeRoot: f.worktreeRoot } : {}),
    ...(testCommand ? { testCommand } : {}),
    ...(cap !== undefined ? { cap } : {}),
    ...(mode ? { mode } : {}),
    ...(instructions ? { instructions } : {}),
    ...(copyFiles.length ? { copyFiles } : {}),
    ...(setup ? { setup } : {}),
    ...(f.noMcp ? { noMcp: true as const } : {}),
  };
}

/** A repo's defaults in a few words, for its row. */
export function repoSummary(d: RepoDefaults): string {
  const parts = [
    d.base ? `from ${d.base}` : null,
    d.mode ? (MODES.find((m) => m.value === d.mode)?.label ?? d.mode) : null,
    d.cap !== undefined ? `at most ${d.cap} member${d.cap === 1 ? '' : 's'}` : null,
    d.testCommand ? `tests: ${d.testCommand}` : null,
    d.worktreeRoot ? `worktrees in ${d.worktreeRoot}` : null,
    d.copyFiles ? `copies ${d.copyFiles.length} path${d.copyFiles.length === 1 ? '' : 's'}` : null,
    d.setup ? `setup: ${d.setup}` : null,
    d.noMcp ? 'without your MCP servers' : null,
    d.instructions ? 'Director instructions' : null,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'No defaults';
}

/**
 * Settings, Repos (docs/SPEC.md, Settings; #511): defaults for the repos the user works in, kept
 * in the app's data folder, never in the repo. Every repo they have used is listed; one with
 * defaults first. A row opens to edit them, then Save or Remove.
 */
export function RepoDefaultsSettings({ launches, shown }: { launches: LaunchApi; shown: boolean }) {
  const [list, setList] = useState<RepoDefaultsList | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The repo being edited, as listed or as picked, and its form.
  const [open, setOpen] = useState<{ repo: string; form: RepoForm } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    launches.repoDefaults().then(setList, (err: unknown) => setError(errorText(err)));
  }, [launches]);
  useEffect(() => {
    if (shown) load();
  }, [shown, load]);

  const saved = list?.repos ?? [];
  const rows = [
    ...saved.map((r) => ({ repo: r.repo, defaults: r as RepoDefaults })),
    ...(list?.used ?? []).map((repo) => ({ repo, defaults: {} as RepoDefaults })),
  ];

  const edit = (repo: string) => {
    setError(null);
    const found = saved.find((r) => samePath(r.repo, repo));
    setOpen(open && samePath(open.repo, repo) ? null : { repo, form: repoForm(found ?? {}) });
  };
  const addRepo = async () => {
    const picked = await window.fd.pickFolder();
    if (typeof picked !== 'string') return;
    const listed = rows.find((r) => samePath(r.repo, picked));
    setError(null);
    setOpen({ repo: listed?.repo ?? picked, form: repoForm(listed?.defaults ?? {}) });
  };
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setOpen(null);
      load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    if (!open) return;
    const defaults = repoDefaultsFrom(open.form);
    if (typeof defaults === 'string') {
      setError(defaults);
      return;
    }
    void run(() => launches.setRepoDefaults(open.repo, defaults));
  };
  const remove = (repo: string) => void run(() => launches.removeRepoDefaults(repo));
  const set = (change: Partial<RepoForm>) =>
    setOpen((old) => (old ? { ...old, form: { ...old.form, ...change } } : old));
  const chooseRoot = async () => {
    const picked = await window.fd.pickFolder();
    if (typeof picked === 'string') set({ worktreeRoot: picked });
  };

  const editor = (repo: string, isSaved: boolean) => {
    if (!open) return null;
    const f = open.form;
    return (
      <div className="repo-defaults-editor">
        <div className="row mission-defaults">
          <label title="The branch worktree launches and missions in this repo start from. Empty uses the branch the repo has checked out.">
            <span>Base branch</span>
            <input
              value={f.base}
              maxLength={255}
              placeholder="Checked-out branch"
              onChange={(e) => set({ base: e.target.value })}
            />
          </label>
          <label
            title={`The most members a Flight Director may run at once in this repo, from 1 to ${MAX_MEMBER_CAP}. Empty uses Settings, Missions.`}
          >
            <span>Members at most</span>
            <input
              inputMode="numeric"
              value={f.cap}
              placeholder="From Missions"
              onChange={(e) => set({ cap: e.target.value })}
            />
          </label>
          <label title="How much launches and missions in this repo may do without asking. Your usual setting leaves it to Settings, Missions, or your Claude Code settings.">
            <span>Permission mode</span>
            <select value={f.mode} onChange={(e) => set({ mode: e.target.value })}>
              {MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label
          className="settings-field"
          title="What a mission's Director runs to test this repo. Empty lets it work that out."
        >
          <span>Test command</span>
          <input
            value={f.testCommand}
            maxLength={MAX_REPO_TEST_COMMAND}
            placeholder="For example: pnpm test"
            onChange={(e) => set({ testCommand: e.target.value })}
          />
        </label>
        <div className="settings-field">
          <span>Worktree folder</span>
          <div className="row">
            <span className="muted source" title={f.worktreeRoot || undefined}>
              {f.worktreeRoot || 'As in Settings, Worktrees'}
            </span>
            <button
              type="button"
              title="Put this repo's launch and mission worktrees under a folder of your choice"
              onClick={() => void chooseRoot()}
            >
              Choose folder...
            </button>
            {f.worktreeRoot && (
              <button
                type="button"
                title="Put this repo's worktrees where Settings, Worktrees says again"
                onClick={() => set({ worktreeRoot: '' })}
              >
                As in Worktrees
              </button>
            )}
          </div>
        </div>
        <label
          className="settings-field"
          title="Copied from the repo's folder into each worktree FlightDirector makes for a launch or a mission. Only what git ignores is copied, never a link, and never over a file that is there. The flight's row names any that was left out."
        >
          <span>Files to copy into new worktrees</span>
          <textarea
            rows={3}
            value={f.copyFiles}
            spellCheck={false}
            placeholder={'One path a line, for example:\n.env\npackages/api/.env.local'}
            onChange={(e) => set({ copyFiles: e.target.value })}
          />
        </label>
        <label
          className="settings-field"
          title="Put first in the first prompt of a flight or mission member in a new worktree. Claude runs it there, with that flight's permission mode; FlightDirector never runs it."
        >
          <span>Setup step for new worktrees</span>
          <input
            value={f.setup}
            maxLength={MAX_REPO_SETUP}
            placeholder="For example: pnpm install"
            onChange={(e) => set({ setup: e.target.value })}
          />
        </label>
        <label
          className="row"
          title="New flights and missions in this repo start none of your own MCP servers, nor those of plugins or your claude.ai connectors (claude --strict-mcp-config), which saves their memory and start time. They cannot use those servers' tools. FlightDirector's own tools, such as a mission's board, still work."
        >
          <input
            type="checkbox"
            checked={f.noMcp}
            onChange={(e) => set({ noMcp: e.target.checked })}
          />
          <span>Start without your MCP servers (their tools can't be used)</span>
        </label>
        <label
          className="settings-field"
          title="Added to the brief of every mission's Director in this repo, after your instructions for every Director."
        >
          <span>Instructions for this repo's Director</span>
          <textarea
            rows={3}
            value={f.instructions}
            maxLength={MAX_REPO_INSTRUCTIONS}
            placeholder="For example: Run pnpm verify before landing. Never change the migrations."
            onChange={(e) => set({ instructions: e.target.value })}
          />
        </label>
        <div className="row">
          <button type="button" className="primary" disabled={busy} onClick={save}>
            Save
          </button>
          {isSaved && (
            <button
              type="button"
              disabled={busy}
              title={`Forget the defaults for ${repo}`}
              onClick={() => remove(repo)}
            >
              Remove
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => setOpen(null)}>
            Cancel
          </button>
        </div>
      </div>
    );
  };

  const picked = open && !rows.some((r) => samePath(r.repo, open.repo)) ? open.repo : null;
  return (
    <div className="repo-defaults-settings">
      <p className="muted">
        Defaults for the repos you work in: the Launch dialog and new missions start from them, and
        you can still change them for one start. Kept in FlightDirector's own data, never in the
        repo.
      </p>
      {!list && !error && <p className="muted">Looking for your repos...</p>}
      {list && rows.length === 0 && !picked && (
        <p className="muted">No repos yet. Start a flight or a mission in one, or add one here.</p>
      )}
      <ul className="repo-defaults-list">
        {rows.map((r) => {
          const isOpen = open !== null && samePath(open.repo, r.repo);
          const isSaved = saved.some((s) => samePath(s.repo, r.repo));
          return (
            <li key={r.repo}>
              <div className="repo-defaults-row">
                <span className="source" title={r.repo}>
                  {r.repo}
                </span>
                <span className="muted">{repoSummary(r.defaults)}</span>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  title={`Change the defaults for ${r.repo}`}
                  onClick={() => edit(r.repo)}
                >
                  Edit
                </button>
              </div>
              {isOpen && editor(r.repo, isSaved)}
            </li>
          );
        })}
        {picked && (
          <li>
            <div className="repo-defaults-row">
              <span className="source" title={picked}>
                {picked}
              </span>
              <span className="muted">No defaults</span>
            </div>
            {editor(picked, false)}
          </li>
        )}
      </ul>
      <button
        type="button"
        title="Pick a repo's folder to give it defaults"
        onClick={() => void addRepo()}
      >
        Add repo...
      </button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
