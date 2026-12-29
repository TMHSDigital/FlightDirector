// Per-repo defaults (docs/SPEC.md, Settings, Repos; #511): repo-defaults.json in the app's data
// folder, never in the repo. Keyed by the repo's root as git names it (8.3 short names written
// long), compared the way Windows compares paths (any case).
import {
  leavesOutMcp,
  MAX_REPO_DEFAULTS,
  NO_MCP_FLAG,
  noRepoDefaults,
  type RepoDefaults,
  RepoDefaultsEntry,
  RepoDefaultsState,
} from '@fd/shared';
import { RequestError } from './errors.js';
import type { GitService } from './git.js';
import { HeldJsonStore, type SettingsStore } from './layouts.js';
import { longPath, pathKey, samePath } from './path-list.js';

/**
 * The key a folder's repo keeps its defaults under: the root of the repo it is in, as git names
 * it, with 8.3 short names written long, so any folder of the repo, however spelled, finds the
 * same entry. Null outside a repo.
 */
export async function canonicalRepo(
  git: Pick<GitService, 'root'>,
  folder: string,
): Promise<string | null> {
  const root = await git.root(folder);
  return root ? longPath(root) : null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whatever is valid in an invalid repo-defaults.json: each repo's entry checked on its own. */
export function salvageRepoDefaults(json: unknown): RepoDefaultsState {
  const list = isRecord(json) && Array.isArray(json.repos) ? json.repos : [];
  const seen = new Set<string>();
  const repos: RepoDefaultsEntry[] = [];
  for (const entry of list) {
    const one = RepoDefaultsEntry.safeParse(entry);
    if (!one.success || repos.length >= MAX_REPO_DEFAULTS) continue;
    const key = pathKey(one.data.repo);
    if (seen.has(key)) continue;
    seen.add(key);
    repos.push(one.data);
  }
  return { repos };
}

/** A repo's fields without its key. */
function fieldsOf(entry: RepoDefaultsEntry): RepoDefaults {
  const { repo: _repo, ...fields } = entry;
  return fields;
}

/**
 * repo-defaults.json: each repo's defaults. Changes are serialized: each reads and writes back.
 * Held in memory as the settings are: a repo's default mode feeds the Assistant's limits.
 */
export class RepoDefaultsStore extends HeldJsonStore<RepoDefaultsState> {
  #queue: Promise<unknown> = Promise.resolve();

  constructor(file: string | null) {
    super(file, RepoDefaultsState, { repos: [] }, salvageRepoDefaults);
  }

  async list(): Promise<RepoDefaultsEntry[]> {
    return (await this.get()).repos;
  }

  /** The defaults kept for the repo whose root is `repo`, or null when it has none. */
  async forRepo(repo: string): Promise<RepoDefaults | null> {
    const found = (await this.get()).repos.find((r) => samePath(r.repo, repo));
    return found ? fieldsOf(found) : null;
  }

  /**
   * Keep `defaults` for the repo whose root is `repo`, in place of what it had. Defaults that set
   * nothing remove its entry. A new repo past MAX_REPO_DEFAULTS is refused.
   */
  set(repo: string, defaults: RepoDefaults): Promise<RepoDefaultsEntry[]> {
    return this.#update((repos) => {
      const at = repos.findIndex((r) => samePath(r.repo, repo));
      if (noRepoDefaults(defaults)) return at < 0 ? repos : repos.filter((_, i) => i !== at);
      // A repo saved before keeps the spelling it was saved under.
      const entry = RepoDefaultsEntry.parse({ ...defaults, repo: repos[at]?.repo ?? repo });
      if (at >= 0) return repos.map((r, i) => (i === at ? entry : r));
      if (repos.length >= MAX_REPO_DEFAULTS) {
        throw new RequestError(
          `Defaults are kept for at most ${MAX_REPO_DEFAULTS} repos. Remove one in Settings, Repos first.`,
        );
      }
      return [...repos, entry];
    });
  }

  /** Forget the defaults of the repo whose root is `repo`. */
  remove(repo: string): Promise<RepoDefaultsEntry[]> {
    return this.#update((repos) => repos.filter((r) => !samePath(r.repo, repo)));
  }

  #update(
    change: (repos: RepoDefaultsEntry[]) => RepoDefaultsEntry[],
  ): Promise<RepoDefaultsEntry[]> {
    const next = this.#queue.then(async () => {
      const repos = (await this.get()).repos;
      const changed = change(repos);
      if (changed !== repos) await this.put({ repos: changed });
      return changed;
    });
    this.#queue = next.catch(() => {});
    return next;
  }
}

/** What finding a repo's defaults needs: the store, when the daemon has one. */
export interface RepoDefaultsSource {
  repoDefaults?: Pick<RepoDefaultsStore, 'forRepo' | 'list'> | undefined;
}

/**
 * The defaults kept for the repo whose root is `repo`, or none. One that cannot be read is said
 * in daemon.log and counts as none: it must never stop a start.
 */
export async function defaultsFor(s: RepoDefaultsSource, repo: string): Promise<RepoDefaults> {
  if (!s.repoDefaults) return {};
  try {
    return (await s.repoDefaults.forRepo(repo)) ?? {};
  } catch (err) {
    console.error('daemon: could not read repo-defaults.json:', err);
    return {};
  }
}

/**
 * Where the repo whose root is `repo` puts its worktrees: its own folder, else Settings'. A
 * settings read that fails throws, as it did before repos had their own.
 */
export async function worktreeRootFor(
  s: RepoDefaultsSource & { settings: Pick<SettingsStore, 'get'> },
  repo: string,
): Promise<string | undefined> {
  const own = (await defaultsFor(s, repo)).worktreeRoot;
  if (own) return own;
  return (await s.settings.get()).worktreeRoot;
}

/**
 * The claude flags of a new flight in `folder`: those asked for, without the user's MCP servers
 * when its repo's defaults say so (#777). Git is asked for the repo only when some repo's do.
 */
export async function newFlightArgs(
  s: RepoDefaultsSource & { git: Pick<GitService, 'root'> },
  folder: string,
  asked: readonly string[] = [],
): Promise<string[]> {
  const args = [...asked];
  if (leavesOutMcp(args)) return args;
  const some = await s.repoDefaults?.list().catch(() => []);
  if (!some?.some((r) => r.noMcp)) return args;
  const repo = await canonicalRepo(s.git, folder);
  return repo && (await defaultsFor(s, repo)).noMcp ? [...args, NO_MCP_FLAG] : args;
}

/** The files the repo whose root is `repo` lists for its new worktrees (#639). */
export async function copyFilesFor(s: RepoDefaultsSource, repo: string): Promise<string[]> {
  return (await defaultsFor(s, repo)).copyFiles ?? [];
}
