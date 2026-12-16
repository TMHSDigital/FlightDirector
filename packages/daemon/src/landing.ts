// Landing a mission (docs/SPEC.md, Flight Director, step 6): the Director's branch moves the base
// forward, fast-forward only, once every member is merged and the work is tested; then the crew's
// worktrees and branches are cleaned up. Fixed argument arrays, never a push, never a force.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { errorText, type FlightInfo, landingBranch, memberBranch, memberLabel } from '@fd/shared';
import { execGit, execGitWrite, type GitExec } from './git.js';
import { type MissionRecord, memberBusy, missionFlights } from './missions.js';
import { type ListedWorktree, parseWorktreeList } from './worktrees.js';

/** What landing did, or why it did not. */
export type LandResult =
  | { landed: true; commits: number; base: string; how: 'checkout' | 'ref' | 'already' }
  | { landed: false; reason: string };

/** Up to five files from `git status --porcelain`, for a refusal. */
function someFiles(porcelain: string): string {
  const files = porcelain
    .split('\n')
    .map((l) => l.slice(3).trim())
    .filter(Boolean);
  return `${files.slice(0, 5).join(', ')}${files.length > 5 ? `, and ${files.length - 5} more` : ''}`;
}

export class LandingService {
  readonly #git: GitExec;
  readonly #write: GitExec;

  /** `write` runs the two commands that move the base, with the longer write timeout (#375). */
  constructor(git: GitExec = execGit, write: GitExec = git === execGit ? execGitWrite : git) {
    this.#git = git;
    this.#write = write;
  }

  async #ok(cwd: string, args: string[]): Promise<string> {
    const r = await this.#git(cwd, args);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `git ${args[0]} failed`);
    return r.stdout;
  }

  async #has(cwd: string, ref: string): Promise<string | null> {
    const r = await this.#git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return r.code === 0 ? r.stdout.trim() : null;
  }

  async #ancestor(cwd: string, a: string, b: string): Promise<boolean> {
    const r = await this.#git(cwd, ['merge-base', '--is-ancestor', a, b]);
    if (r.code > 1) throw new Error(r.stderr.trim() || 'git merge-base failed');
    return r.code === 0;
  }

  /**
   * Whether a branch has moved from the commit it was made at (its oldest reflog entry): a
   * member that committed nothing has not. With no reflog to read, it counts as moved.
   */
  async #moved(cwd: string, branch: string, at: string): Promise<boolean> {
    const r = await this.#git(cwd, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`]);
    const start = r.code === 0 ? r.stdout.trim().split(/\r?\n/).at(-1)?.trim() : undefined;
    return !start || start !== at;
  }

  async #worktrees(repo: string): Promise<ListedWorktree[]> {
    return parseWorktreeList(await this.#ok(repo, ['worktree', 'list', '--porcelain']));
  }

  /**
   * The worktree where a rebase or a bisect of `branch` is in progress, if any. Git lists such a
   * worktree as detached, though the branch is still its own: the rebase writes the branch when
   * it finishes, and ending the bisect checks it out again. Read from the files git keeps for
   * them (`rebase-merge/head-name`, `rebase-apply/head-name`, `BISECT_START`).
   */
  async #midway(
    listed: readonly ListedWorktree[],
    branch: string,
  ): Promise<{ path: string; what: 'rebase' | 'bisect' } | null> {
    for (const w of listed) {
      if (w.branch !== null) continue;
      // A worktree whose folder is gone cannot be answered for, and has nothing in progress.
      const r = await this.#git(w.path, [
        'rev-parse',
        '--git-path',
        'rebase-merge/head-name',
        '--git-path',
        'rebase-apply/head-name',
        '--git-path',
        'BISECT_START',
      ]).catch(() => null);
      if (r?.code !== 0) continue;
      const files = r.stdout.split(/\r?\n/).filter(Boolean);
      for (const [i, file] of files.entries()) {
        const text = await readFile(path.resolve(w.path, file), 'utf8').catch(() => null);
        if (text?.trim().replace(/^refs\/heads\//, '') === branch) {
          return { path: w.path, what: i < 2 ? 'rebase' : 'bisect' };
        }
      }
    }
    return null;
  }

  /** A worktree whose HEAD is the commit `tip`, if any. */
  async #at(listed: readonly ListedWorktree[], tip: string): Promise<string | null> {
    for (const w of listed) {
      if ((await this.#has(w.path, 'HEAD').catch(() => null)) === tip) return w.path;
    }
    return null;
  }

  /** The commit a mission's landing branch is at, or null when it is missing (#510). Read only. */
  async landingTip(mission: MissionRecord): Promise<string | null> {
    return this.#has(mission.repo, `refs/heads/${landingBranch(mission.name)}`);
  }

  /**
   * Move the base to the Director's branch, fast-forward only, if everything is ready; otherwise
   * say what to do first. Nothing is changed unless it lands.
   */
  async land(
    mission: MissionRecord,
    flights: readonly FlightInfo[],
    /** Called with the commit the base is to move to, before git is asked (#617). */
    moving: (tip: string) => Promise<void> = async () => {},
  ): Promise<LandResult> {
    const refuse = (reason: string): LandResult => ({ landed: false, reason });
    const { director, members } = missionFlights(mission.id, flights);
    const unfinished = members.filter(memberBusy);
    const cut = unfinished.filter((f) => f.interrupted === true).map(memberLabel);
    const working = unfinished.filter((f) => f.interrupted !== true).map(memberLabel);
    if (working.length || cut.length) {
      const parts = [
        working.length
          ? `${working.join(', ')} ${working.length === 1 ? 'is' : 'are'} still working.`
          : '',
        cut.length
          ? `${cut.join(', ')} ${cut.length === 1 ? 'was' : 'were'} cut off in the middle of a turn when FlightDirector stopped: send_member ${cut.length === 1 ? 'it' : 'them'} to finish it.`
          : '',
      ];
      return refuse(
        `${parts.filter(Boolean).join(' ')} Land once every member is done, or stop_member the ones you are leaving out.`,
      );
    }
    const repo = mission.repo;
    const landing = landingBranch(mission.name);
    const tip = await this.#has(repo, `refs/heads/${landing}`);
    if (!tip) return refuse(`Your branch ${landing} is missing.`);

    if (director?.worktree && !director.worktreeRemoved) {
      const dirty = await this.#ok(director.worktree.path, ['status', '--porcelain']);
      if (dirty.trim()) {
        return refuse(
          `You have uncommitted changes (${someFiles(dirty)}). Commit what belongs in the result, discard the rest, then land again.`,
        );
      }
    }

    // Every member's work must be in the Director's branch, unless the Director stopped it with
    // stop_member (a member the user stopped still holds the landing back): the plan's members,
    // any that started under an earlier plan the Director has replaced since, and, from git, any
    // whose row was closed or that ran before a restart (#370).
    const branches = new Map<string, string>();
    for (const name of [
      ...(mission.plan?.members.map((m) => m.name) ?? []),
      ...members.flatMap((f) => (f.name ? [f.name] : [])),
    ]) {
      const branch = memberBranch(mission.name, name);
      if (!branches.has(branch)) branches.set(branch, name);
    }
    const prefix = landing.replace(/landing$/, '');
    for (const ref of (
      await this.#ok(repo, ['for-each-ref', '--format=%(refname)', `refs/heads/${prefix}`])
    ).split(/\r?\n/)) {
      const branch = ref.replace(/^refs\/heads\//, '');
      if (branch && branch !== landing && !branches.has(branch)) {
        branches.set(branch, branch.slice(prefix.length));
      }
    }
    const unmerged: string[] = [];
    // Whether any member's work is in the Director's branch: a mission that never started one has
    // landed nothing, even when its branch is still the base's commit.
    let merged = false;
    for (const [branch, name] of branches) {
      const at = await this.#has(repo, `refs/heads/${branch}`);
      if (!at) continue;
      if (await this.#ancestor(repo, `refs/heads/${branch}`, tip)) {
        // A member branch that never moved holds no work, though it is in the tip (#418).
        if (await this.#moved(repo, branch, at)) merged = true;
        continue;
      }
      const flight = members
        .filter((f) => f.name && memberBranch(mission.name, f.name) === branch)
        .at(-1);
      if (flight?.stopped && mission.directorStopped?.includes(flight.id)) continue;
      if ((!flight || flight.exit) && mission.leftOut?.includes(branch)) continue;
      unmerged.push(name);
    }
    if (unmerged.length) {
      return refuse(
        `Not merged into your branch yet: ${unmerged.join(', ')}. Merge ${unmerged.length === 1 ? 'it' : 'them'} (git merge <branch>), or stop_member a member you are leaving out, then land again.`,
      );
    }

    const baseRef = `refs/heads/${mission.base}`;
    const baseTip = await this.#has(repo, baseRef);
    if (!baseTip) return refuse(`The base branch ${mission.base} is missing.`);
    if (!(await this.#ancestor(repo, baseTip, tip))) {
      return refuse(
        `${mission.base} has moved on since you branched. Merge ${mission.base} into your branch (git merge ${mission.base}), test again, then land.`,
      );
    }
    const commits =
      Number((await this.#ok(repo, ['rev-list', '--count', `${baseTip}..${tip}`])).trim()) || 0;
    if (commits === 0) {
      // The base already has all of it, the crew's work included: a landing that moved the base
      // but stopped before the record said so (a Quit or crash in between, #374) is done.
      if ((merged || mission.landingTip === tip) && tip === baseTip) {
        return { landed: true, commits: 0, base: mission.base, how: 'already' };
      }
      return refuse(`Your branch has nothing that is not in ${mission.base} yet.`);
    }
    // The user asked for a recorded check (#510): only one of this very commit counts. The daemon
    // never runs the tests itself; the Director records what it ran with record_check.
    if (mission.requireCheck && mission.check?.commit !== tip) {
      const last = mission.check
        ? `The last check you recorded is of ${mission.check.commit.slice(0, 7)}, but your branch is at ${tip.slice(0, 7)} now.`
        : `No check is recorded for your branch's tip (${tip.slice(0, 7)}).`;
      return refuse(
        `The user asked for a recorded check before landing. ${last} Verify the current tip (run the tests on it), call record_check with commit ${tip} and a summary of what you ran and saw, then land again.`,
      );
    }

    const listed = await this.#worktrees(repo);
    const checkout = listed.find((w) => w.branch === mission.base)?.path ?? null;
    if (checkout) {
      // Tracked files only: a fast-forward never touches an untracked file, and git itself
      // refuses (below) if it would have to overwrite one.
      const dirty = await this.#ok(checkout, ['status', '--porcelain', '--untracked-files=no']);
      if (dirty.trim()) {
        return refuse(
          `The user's checkout of ${mission.base} (${checkout}) has uncommitted changes (${someFiles(dirty)}). FlightDirector only moves it when it is clean: tell the user, and land again once they have committed or stashed them.`,
        );
      }
      await moving(tip);
      let r: Awaited<ReturnType<GitExec>>;
      try {
        r = await this.#write(checkout, ['merge', '--ff-only', '--no-edit', tip]);
      } catch (err) {
        // Stopped part way (it ran out of time, or was killed): git may have left a lock behind.
        return refuse(
          `git was stopped part way through moving ${mission.base} in the user's checkout (${checkout}): ${errorText(err)}. Tell the user: if git there says index.lock exists, and no other git is running, they can delete .git\\index.lock and check git status before you land again.`,
        );
      }
      if (r.code !== 0)
        return refuse(
          `${mission.base} could not be moved: ${r.stderr.trim() || 'git merge failed'}`,
        );
      return { landed: true, commits, base: mission.base, how: 'checkout' };
    }
    // A checkout in the middle of a rebase or a bisect looks detached, but the base is still its
    // branch: moving the ref under it would be undone or mixed up when that finishes.
    const midway = await this.#midway(listed, mission.base);
    if (midway) {
      return refuse(
        `The user's checkout of ${mission.base} (${midway.path}) is in the middle of a ${midway.what}. FlightDirector does not move ${mission.base} under it: tell the user, and land again once they have finished or aborted it.`,
      );
    }
    // Checked out nowhere: move the ref, only if it is still where it was.
    await moving(tip);
    const moved = await this.#write(repo, ['update-ref', baseRef, tip, baseTip]);
    // Refused, as a failed merge is, so the mission's log and record say why (#501).
    if (moved.code !== 0) {
      return refuse(
        `${mission.base} could not be moved: ${moved.stderr.trim() || 'git update-ref failed'}. It may have moved meanwhile: land again.`,
      );
    }
    return { landed: true, commits, base: mission.base, how: 'ref' };
  }

  /**
   * After landing: delete the mission's branches that are merged into the base, with `git branch
   * -d` (which refuses an unmerged one), from the base's checkout when there is one. `git branch
   * -d` judges a branch against the HEAD of the folder it runs in, so when the base is checked out
   * nowhere, a branch is judged against the base here first, and then deleted from a worktree
   * whose HEAD is the base's commit (after a landing, the Director's). With no such worktree, git
   * deletes only what is also in the main folder's HEAD; the rest is kept. Resolves to the
   * branches deleted and the ones kept, with why.
   */
  async deleteBranches(
    mission: MissionRecord,
    started: readonly string[],
    landing = true,
  ): Promise<{ deleted: string[]; kept: string[] }> {
    const listed = await this.#worktrees(mission.repo);
    const checkout = listed.find((w) => w.branch === mission.base)?.path ?? null;
    const baseTip = checkout ? null : await this.#has(mission.repo, `refs/heads/${mission.base}`);
    const where = checkout ?? (baseTip && (await this.#at(listed, baseTip))) ?? mission.repo;
    const branches = [
      ...new Set([
        ...started.map((n) => memberBranch(mission.name, n)),
        // The Director's own branch stays while the Director does.
        ...(landing ? [landingBranch(mission.name)] : []),
      ]),
    ];
    const deleted: string[] = [];
    const kept: string[] = [];
    for (const b of branches) {
      if (!(await this.#has(mission.repo, `refs/heads/${b}`))) continue;
      if (
        !checkout &&
        !(baseTip && (await this.#ancestor(mission.repo, `refs/heads/${b}`, baseTip)))
      ) {
        kept.push(`${b} (not fully merged into ${mission.base})`);
        continue;
      }
      const r = await this.#git(where, ['branch', '-d', b]);
      if (r.code === 0) deleted.push(b);
      else if (!checkout && /not fully merged/.test(r.stderr)) {
        kept.push(
          `${b} (it is in ${mission.base}, but git only deletes it from a folder that has ${mission.base}'s commit checked out)`,
        );
      } else kept.push(`${b} (${r.stderr.trim().split('\n')[0] || 'git would not delete it'})`);
    }
    return { deleted, kept };
  }
}
