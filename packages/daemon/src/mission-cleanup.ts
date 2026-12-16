// Cleaning up after a mission that is over (docs/SPEC.md, Flight Director): stopping its crew,
// removing its worktrees and merged branches, the passes that retry, and abandoning a mission.
// Split out of director.ts (#398).

import { stat } from 'node:fs/promises';
import path from 'node:path';
import {
  branchSlug,
  errorText,
  type FlightInfo,
  type FlightRecord,
  landingBranch,
  memberBranch,
  memberLabel,
} from '@fd/shared';
import type { DirectorServices } from './director.js';
import { UnknownFlightError } from './flights.js';
import { MissionConflict } from './mission-start.js';
import { type MissionRecord, missionEnded, missionFlights } from './missions.js';
import { isInside, samePath } from './path-list.js';
import { worktreeRootFor } from './repo-defaults.js';

const live = (f: FlightInfo) => f.exit === null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Whether a landed mission's Director is still around: running, or stopped by Quit and waiting
 * in the resume banner. Either way its worktree and landing branch stay.
 */
function directorStays(s: DirectorServices, mission: MissionRecord): boolean {
  if (mission.landedAt === null) return false;
  const its = (x: Pick<FlightRecord, 'constellation' | 'role'>) =>
    x.constellation?.id === mission.id && x.role === 'director';
  return s.registry.list().some((f) => its(f) && live(f)) || s.resumable().some(its);
}

/**
 * Cleans up after a mission that is over (landed, or abandoned): stops its members, removes the
 * mission's worktrees (any with uncommitted changes is kept), and deletes its branches that are
 * merged, then logs what was done and kept. A landed mission's Director stays as long as its
 * session runs or is offered for resume, with its worktree and branch, so the user can still talk
 * to it; those go on a later pass, once it has ended or its offer was dismissed. Resolves to
 * whether cleanup is finished: false while the Director stays, or something could not be removed
 * yet and is worth another try. `report`: the first pass for a landing, an abandon, or a Director
 * that ended, which says what it kept even when it removed nothing (#550); a retry does not.
 */
export async function cleanupMission(
  s: DirectorServices,
  missionId: string,
  report = false,
): Promise<boolean> {
  const mission = s.missions.get(missionId);
  if (!mission || !missionEnded(mission)) return true;
  // A later mission of the same name in this repo owns these branch names now: this record's
  // cleanup goes by name, so it stops here and touches nothing of the other's (#419).
  const slug = branchSlug(mission.name, 'group');
  const later = s.missions
    .list()
    .some(
      (r) =>
        r.id !== mission.id &&
        r.createdAt > mission.createdAt &&
        samePath(r.repo, mission.repo) &&
        branchSlug(r.name, 'group') === slug,
    );
  // Nothing of it is left for its cleanup to remove: recorded as done, so the user can remove it
  // from history (#561), and the ended missions past the limit are forgotten in turn.
  const done = async () => {
    await s.missions
      .update(missionId, (r) => ({ ...r, cleanedAt: Date.now() }))
      .catch((err: unknown) => console.error(`daemon: could not save mission ${missionId}:`, err));
    return true;
  };
  if (later) return done();
  const mine = () => s.registry.list().filter((f) => f.constellation?.id === missionId);
  const keepsDirector = mission.landedAt !== null;
  const going = () => mine().filter((f) => live(f) && !(keepsDirector && f.role === 'director'));
  for (const f of going()) s.registry.stop(f.id);
  for (let i = 0; i < 50 && going().length > 0; i++) await sleep(200);
  // Its repo folder is gone (deleted or moved) from a drive that is there: git can list nothing
  // there, so nothing more can be cleaned up. A folder only out of reach (a share that is down, a
  // drive not plugged in) is tried again as before. Its flights are stopped first all the same.
  const missing = (p: string) =>
    stat(p).then(
      () => false,
      (err: NodeJS.ErrnoException) => err.code === 'ENOENT',
    );
  const root = path.parse(mission.repo).root;
  if (
    !directorStays(s, mission) &&
    (await missing(mission.repo)) &&
    root !== '' &&
    !(await missing(root))
  ) {
    // Said in its log: worktree folders made beside the repo may still be on disk.
    await s.missions
      .log(missionId, {
        kind: 'mission',
        text: `Cleanup stopped: the repo folder ${mission.repo} is gone, so git can clean up nothing more. Worktree folders this mission made elsewhere are left as they are.`,
      })
      .catch(() => {});
    return done();
  }
  const directorRuns = directorStays(s, mission);
  // Every member the plan names or that ever started. Git says which worktrees are theirs: a
  // member's row may have been closed, and after a restart no flight is on the board at all.
  const landing = landingBranch(mission.name);
  // And every member branch git has for it: a member of a replaced plan whose row was closed is in
  // neither list (#370). Its branch name ends in the member's slug, which names the same branch.
  const prefix = landing.replace(/landing$/, '');
  const fromGit = await s.worktrees.branches(mission.repo, prefix).catch(() => [] as string[]);
  const members = [
    ...new Set([
      ...(mission.plan?.members.map((m) => m.name) ?? []),
      ...missionFlights(missionId, mine()).members.map(memberLabel),
      ...fromGit.filter((b) => b !== landing).map((b) => b.slice(prefix.length)),
    ]),
  ];
  const branches = new Set([landing, ...members.map((n) => memberBranch(mission.name, n))]);
  const removed: string[] = [];
  const kept: string[] = [];
  // Worth another try later: a flight still ending, a folder still held open.
  let retry = false;
  // Worktrees whose removal failed this pass, by folder.
  const failed: string[] = [];
  const worktreeRoot = await worktreeRootFor(s, mission.repo).catch(() => undefined);
  const worktrees = await s.worktrees.onBranches(mission.repo, branches).catch((err: unknown) => {
    kept.push(`the worktrees (${errorText(err)})`);
    retry = true;
    return [];
  });
  for (const w of worktrees) {
    if (directorRuns && w.branch === landing) continue;
    const flights = mine().filter((f) => f.worktree && samePath(f.worktree.path, w.path));
    const name = flights[0] ? memberLabel(flights[0]) : w.branch;
    if (flights.some(live)) {
      kept.push(`${name}'s worktree (its flight is still running)`);
      retry = true;
      continue;
    }
    try {
      const changes = await s.worktrees.changes(w);
      if (changes > 0) {
        kept.push(`${name}'s worktree (${changes} uncommitted file${changes === 1 ? '' : 's'})`);
        continue;
      }
      // A flight may have been resumed in it while git status ran (#502).
      const inIt = (p: string | undefined) => p !== undefined && isInside(p, w.path);
      if (s.registry.list().some((f) => live(f) && (inIt(f.cwd) || inIt(f.worktree?.path)))) {
        kept.push(`${name}'s worktree (a flight is running in it)`);
        retry = true;
        continue;
      }
      await s.worktrees.removeAll({ repo: mission.repo, path: w.path }, worktreeRoot);
      for (const f of flights) {
        // Closed while its worktree was removed (removing can take a while): it has no row left
        // to clear, and the worktree is gone all the same (#459).
        try {
          s.registry.clearWorktree(f.id);
        } catch (err) {
          if (!(err instanceof UnknownFlightError)) throw err;
        }
      }
      removed.push(name);
    } catch (err) {
      kept.push(`${name}'s worktree (${errorText(err)})`);
      retry = true;
      failed.push(w.path);
    }
  }
  // Folders whose worktree git dropped while a held file kept the folder (#559): git lists them no
  // longer, so only the record finds them. removeAll deletes one only inside the worktree folder
  // for this repo, not listed by git, with no .git in it.
  const owed: string[] = [];
  for (const p of mission.leftovers ?? []) {
    if (worktrees.some((w) => samePath(w.path, p))) continue;
    try {
      await s.worktrees.removeAll({ repo: mission.repo, path: p }, worktreeRoot);
      removed.push(path.basename(p));
    } catch (err) {
      kept.push(`the folder ${p} (${errorText(err)})`);
      owed.push(p);
      retry = true;
    }
  }
  const leftovers = [...new Set([...owed, ...failed])];
  if (leftovers.join('\0') !== (mission.leftovers ?? []).join('\0')) {
    await s.missions
      .update(missionId, (r) => {
        const { leftovers: _was, ...rest } = r;
        return leftovers.length > 0 ? { ...rest, leftovers } : rest;
      })
      .catch((err: unknown) => console.error(`daemon: could not save mission ${missionId}:`, err));
  }
  const deleted = await s.landing
    .deleteBranches(mission, members, !directorRuns)
    .catch((err: unknown) => ({
      deleted: [] as string[],
      kept: [`the branches (${errorText(err)})`],
    }));
  kept.push(...deleted.kept);
  const finished = !directorRuns && !retry;
  if (finished) {
    await s.missions
      .update(missionId, (r) => ({ ...r, cleanedAt: Date.now() }))
      .catch((err: unknown) => console.error(`daemon: could not save mission ${missionId}:`, err));
  }
  // A pass that changed nothing and is not the last says nothing, unless it is the first and kept
  // something: otherwise a crew kept whole (each worktree with uncommitted files) is never told.
  if (removed.length + deleted.deleted.length > 0 || finished || (report && kept.length > 0)) {
    await s.missions.log(missionId, {
      kind: 'landing',
      text: `Cleaned up${directorRuns ? ' the crew' : ''}: removed ${removed.length} worktree${removed.length === 1 ? '' : 's'} and deleted ${deleted.deleted.length} branch${deleted.deleted.length === 1 ? '' : 'es'}.${kept.length ? ` Kept: ${kept.join('; ')}.` : ''}${directorRuns ? ' The Flight Director stays so you can talk to it; its worktree and branch go when its session ends.' : ''}`,
    });
  }
  return finished;
}

/** How often cleanup is tried again when something could not be removed, and how long between. */
export const CLEANUP_RETRIES = 5;
export const CLEANUP_RETRY_MS = 15_000;

/**
 * Cleans up a mission as soon as it lands or is abandoned (`cleanup` on the returned object),
 * again when a landed mission's Director ends, a few more times when something could not be
 * removed yet, and at daemon start for a mission that ended but was not cleaned up.
 */
export function wireMissionCleanup(
  s: DirectorServices,
  retryMs = CLEANUP_RETRY_MS,
): {
  cleanup: (missionId: string) => Promise<void>;
  /** A pass over every mission that is over and not yet cleaned up. */
  cleanupEnded: () => void;
} {
  const running = new Map<string, Promise<void>>();
  const tries = new Map<string, number>();
  const run = (missionId: string): Promise<void> => {
    const already = running.get(missionId);
    if (already) return already;
    const pass = cleanupMission(s, missionId, !tries.has(missionId))
      .then((finished) => {
        running.delete(missionId);
        const mission = s.missions.get(missionId);
        const n = (tries.get(missionId) ?? 0) + 1;
        if (finished || !mission) {
          tries.delete(missionId);
        } else if (!directorStays(s, mission) && n <= CLEANUP_RETRIES) {
          // Something was still held open; it is usually free moments later.
          tries.set(missionId, n);
          setTimeout(() => void run(missionId), retryMs).unref();
        } else if (!directorStays(s, mission) && n === CLEANUP_RETRIES + 1) {
          // Out of tries: the mission's log says so once, not only the first pass (#618).
          tries.set(missionId, n);
          const kept = mission.leftovers?.length ? `: kept ${mission.leftovers.join(', ')}` : '';
          void s.missions
            .log(missionId, {
              kind: 'mission',
              text: `Cleanup stopped trying${kept}. It is tried again when FlightDirector next starts.`,
            })
            .catch(() => {});
        }
      })
      .catch((err: unknown) => {
        running.delete(missionId);
        console.error(`daemon: cleanup of mission ${missionId} failed:`, err);
      });
    running.set(missionId, pass);
    return pass;
  };
  // The land tool saves landedAt before it logs the landing: the record says it landed, whatever
  // the line's wording (#326).
  s.missions.onLog((missionId, entry) => {
    if (entry.kind === 'landing' && s.missions.get(missionId)?.landedAt != null)
      void run(missionId);
  });
  // A landed mission's Director has ended: the rest can go. Whether it runs is noted from the
  // start, not only once landed, so an exit with no board change since the landing counts (#504).
  const directorRan = new Map<string, boolean>();
  s.registry.onChange(() => {
    const flights = s.registry.list();
    for (const m of s.missions.list()) {
      if (m.cleanedAt !== undefined) {
        directorRan.delete(m.id);
        continue;
      }
      const runs = flights.some(
        (f) => f.constellation?.id === m.id && f.role === 'director' && live(f),
      );
      if (m.landedAt !== null && directorRan.get(m.id) && !runs) {
        tries.delete(m.id);
        void run(m.id);
      }
      directorRan.set(m.id, runs);
    }
  });
  const cleanupEnded = () => {
    for (const m of s.missions.list()) {
      if (missionEnded(m) && m.cleanedAt === undefined) void run(m.id);
    }
  };
  cleanupEnded();
  return { cleanup: run, cleanupEnded };
}

/**
 * Abandon a mission that has not landed: it is marked abandoned, its Director and members are
 * stopped, and cleanup removes its clean worktrees and its merged branches. Work that was never
 * merged stays on its branch, which is kept and named in the log.
 */
export async function abandonMission(
  s: DirectorServices,
  missionId: string,
  cleanup: (missionId: string) => Promise<void>,
  /** Who abandoned it, for its log: the user, or the Assistant for them in Full. */
  who = 'You',
): Promise<void> {
  const mission = s.missions.get(missionId);
  if (!mission) throw new MissionConflict(`unknown mission ${missionId}`);
  if (mission.landedAt !== null) throw new MissionConflict('This mission has already landed.');
  if (s.crew.landing.has(missionId)) {
    throw new MissionConflict(
      'The Flight Director is landing this mission right now. Try again in a moment.',
    );
  }
  if (mission.abandonedAt === undefined) {
    await s.missions.update(missionId, (r) => ({ ...r, abandonedAt: Date.now() }));
    await s.missions.log(missionId, {
      kind: 'mission',
      text: `${who} abandoned the mission. Its flights are stopped; work that was never merged stays on its branch.`,
    });
  }
  await cleanup(missionId);
}
