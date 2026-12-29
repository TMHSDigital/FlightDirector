// Starting a Flight Director mission (docs/SPEC.md, Flight Director, step 1): the Director's
// worktree on the mission's landing branch, the Director flight, and the mission's record.
import { randomUUID } from 'node:crypto';
import {
  BranchName,
  branchSlug,
  type CreateMissionRequest,
  DEFAULT_MEMBER_CAP,
  directorBrief,
  type FlightInfo,
  type FlightRecord,
  landingBranch,
  leavesOutMcp,
  MISSION_OVER_PHASES,
  type MissionInfo,
  missionName,
  NO_MCP_FLAG,
  planOwners,
  planProblem,
  type Settings,
} from '@fd/shared';
import { ConflictError, RequestError } from './errors.js';
import type { CreateOptions, FlightRegistry } from './flights.js';
import type { GitService } from './git.js';
import type { LandingService } from './landing.js';
import type { SettingsStore } from './layouts.js';
import {
  type MissionRecord,
  type MissionService,
  missionEnded,
  missionInfo,
  missionPhase,
  missionsToForget,
} from './missions.js';
import { pathKey, samePath } from './path-list.js';
import type { PermissionDesk } from './permissions.js';
import {
  copyFilesFor,
  defaultsFor,
  type RepoDefaultsStore,
  worktreeRootFor,
} from './repo-defaults.js';
import { startInWorktree, type WorktreeRepoStore, type WorktreeService } from './worktrees.js';

/** Another mission is already running under the same branches. */
export class MissionConflict extends ConflictError {}

/** What starting a mission uses. */
export interface MissionServices {
  registry: FlightRegistry;
  missions: MissionService;
  git: GitService;
  settings: SettingsStore;
  worktrees: WorktreeService;
  worktreeRepos: WorktreeRepoStore;
  /** Takes back the landing branch of a mission whose Director did not start. */
  landing: LandingService;
  /** The user's defaults for each repo (Settings, Repos, #511); none when omitted. */
  repoDefaults?: RepoDefaultsStore | undefined;
  /** The resume banner's offers: a mission with one waiting there is not forgotten (#576). */
  resume?: { pending(): readonly FlightRecord[] } | undefined;
}

/** The Director flight's name on the board. */
export const DIRECTOR_NAME = 'Flight Director';

/** Every mission as the board shows it, with the permission cards waiting on each. */
export function missionList(
  s: Pick<MissionServices, 'registry' | 'missions'> & { permissions?: PermissionDesk },
): MissionInfo[] {
  const flights = s.registry.list();
  return s.missions.list().map((r) => missionInfo(r, flights, s.permissions?.cards(r.id)));
}

/**
 * Mission names (repo and branch slug) being started: a start is saved only once its worktree is
 * made and its Director started, so two at once with one name would otherwise both pass the
 * checks and share branches and a worktree.
 */
const starting = new Set<string>();

/**
 * Starts a mission: refuses one that would share branches with a mission still running in the
 * repo, makes (or reuses) the Director's worktree on the landing branch from the base, starts the
 * Director with its brief and the goal, and saves the mission. `create` starts a flight as the
 * API does (and adds its folder to Recent).
 */
export async function startMission(
  s: MissionServices,
  body: CreateMissionRequest,
  create: (cwd: string, options: CreateOptions) => Promise<FlightInfo>,
): Promise<{ mission: MissionInfo; director: FlightInfo }> {
  const repo = await s.git.root(body.repo);
  if (!repo) throw new RequestError(`${body.repo} is not in a git repository.`);
  const problem = body.crew ? planProblem(body.crew) : null;
  if (problem) throw new RequestError(problem);
  const asked = body.name ?? missionName(body.goal);
  const flights = s.registry.list();
  const running = (candidate: string) =>
    s.missions
      .list()
      .find(
        (r) =>
          samePath(r.repo, repo) &&
          branchSlug(r.name, 'group') === branchSlug(candidate, 'group') &&
          !MISSION_OVER_PHASES.includes(missionPhase(r, flights)),
      );
  // An ended mission of this name whose cleanup has not finished still holds it: that cleanup
  // goes by branch name, and would reach a new mission's worktrees and branches (#419).
  const uncleaned = (candidate: string) =>
    s.missions
      .list()
      .some(
        (r) =>
          samePath(r.repo, repo) &&
          branchSlug(r.name, 'group') === branchSlug(candidate, 'group') &&
          missionEnded(r) &&
          r.cleanedAt === undefined,
      );
  const startKey = (candidate: string) => `${pathKey(repo)}|${branchSlug(candidate, 'group')}`;
  const being = (candidate: string) => starting.has(startKey(candidate));
  const clash = running(asked)?.name ?? (being(asked) ? asked : null);
  if (clash) {
    throw new MissionConflict(
      `A mission named ${clash} is already running in this repo. Give this one another name.`,
    );
  }
  // An earlier mission of this name left a branch behind (it stopped without landing, or a
  // member's unmerged branch was kept when it was cleaned up): this one takes the next free name,
  // so its branches are new, cut from the base. Any branch counts, not only the Director's: a
  // member started on a branch that is already there would check out that old work.
  const left = async (candidate: string) =>
    (await s.worktrees.branches(repo, landingBranch(candidate).replace(/landing$/, ''))).length > 0;
  let name = asked;
  for (let n = 2; (await left(name)) || running(name) || being(name) || uncleaned(name); n++) {
    if (n > 50) {
      throw new MissionConflict(
        `Too many earlier missions are named ${asked} in this repo. Give this one another name.`,
      );
    }
    name = `${asked.slice(0, 76).trim()} ${n}`;
  }
  // Taken with nothing awaited since the checks above, and given back once the mission is saved
  // (from then on it is found among the records) or its start failed.
  const key = startKey(name);
  starting.add(key);
  try {
    return await startNamed(s, body, create, repo, name);
  } finally {
    starting.delete(key);
  }
}

/** The rest of startMission, once `name` is free in `repo` and reserved for this start. */
async function startNamed(
  s: MissionServices,
  body: CreateMissionRequest,
  create: (cwd: string, options: CreateOptions) => Promise<FlightInfo>,
  repo: string,
  name: string,
): Promise<{ mission: MissionInfo; director: FlightInfo }> {
  const slug = branchSlug(name, 'group');
  // The base must be a branch: it is what the work lands on.
  const base = body.base ?? (await s.worktrees.currentBranch(repo));
  if (base && !BranchName.safeParse(base).success) {
    throw new RequestError(
      `${base.slice(0, 200)} is not a branch name a mission can land on. Check out another branch, or set Base branch under Advanced.`,
    );
  }
  if (!base) {
    throw new RequestError(
      'The repo is not on a branch. Check out the branch the work should land on, or set Base branch under Advanced.',
    );
  }
  // And a local one, spelled as git has it: landing moves refs/heads/<base>, so a tag, a remote
  // branch, or another case of the name would start a mission that can never land.
  if (!(await s.worktrees.branches(repo, base)).includes(base)) {
    throw new RequestError(
      `${base} is not a branch in this repo. A mission lands on a local branch: check the name, and its capital letters, under Advanced.`,
    );
  }

  const id = randomUUID();
  const record: MissionRecord = {
    id,
    name,
    goal: body.goal,
    repo,
    base,
    args: body.args ?? [],
    cap: body.cap ?? DEFAULT_MEMBER_CAP,
    ...(body.testCommand ? { testCommand: body.testCommand } : {}),
    ...(body.instructions ? { instructions: body.instructions } : {}),
    plan: body.crew ?? null,
    ...(body.crew ? { crewWritten: true } : {}),
    ...(body.requireCheck ? { requireCheck: true } : {}),
    approved: body.crew !== undefined,
    owners: body.crew ? planOwners(body.crew) : [],
    createdAt: Date.now(),
    landedAt: null,
  };
  const worktreeRoot = await worktreeRootFor(s, repo);
  // The user's standing instructions for every mission in this repo (#511), whoever starts it.
  const { instructions: repoStanding, setup, noMcp } = await defaultsFor(s, repo);
  // Its Director and every member, as their other flags (#777).
  if (noMcp && !leavesOutMcp(record.args)) record.args = [...record.args, NO_MCP_FLAG];
  // Nothing owns a worktree made for a Director that did not start, so it is taken back out, and
  // the landing branch made with it: left behind, it would turn a retry into "Name 2". The name
  // was free of branches before this start, so the branch is this start's own, with no work on
  // it, and git branch -d refuses one that has any.
  const director = await startInWorktree(
    s.worktrees,
    {
      repo,
      flight: `${slug}-director`,
      spec: { branch: landingBranch(name), base },
      root: worktreeRoot,
      copyFiles: (at) => copyFilesFor(s, at),
    },
    async (made) => {
      await s.worktreeRepos
        .add(made.worktree.repo)
        .catch((e: unknown) => console.error('daemon: could not save worktree repos:', e));
      return create(made.cwd, {
        name: DIRECTOR_NAME,
        args: record.args,
        worktree: made.worktree,
        constellation: { id, name },
        role: 'director',
        prompt: directorBrief({
          ...record,
          crewWritten: body.crew !== undefined,
          standing: (await s.settings.get().catch(() => ({}) as Settings)).directorInstructions,
          repoStanding,
          setup,
        }),
        notCopied: made.notCopied,
      });
    },
    () => s.landing.deleteBranches(record, []),
  );
  await s.missions.remove(
    missionsToForget(s.missions.list(), s.registry.list(), s.resume?.pending() ?? []),
  );
  await s.missions.add(record);
  await s.missions.log(id, {
    kind: 'mission',
    text: `Mission started on ${base}${body.crew ? ', with a crew you wrote' : ''}: ${body.goal}`,
  });
  return { mission: missionInfo(record, s.registry.list()), director };
}
