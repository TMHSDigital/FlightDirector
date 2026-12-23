// Hand off (docs/SPEC.md, Handing a flight off; #508): start a fresh Claude Code session on an
// earlier flight's work, from a first prompt made of what the daemon knows of that flight. The
// user reads and edits the prompt before it is sent.
import type { FlightInfo, GitSummary, HandoffDraft, HandoffRequest } from '@fd/shared';
import { createFlight, runningInWorktree, startFlight, worktreeGone } from './flight-start.js';
import { FlightError, type FlightRegistry } from './flights.js';
import { recentFolder } from './recent.js';
import type { RepoDefaultsSource } from './repo-defaults.js';
import { restartOptions } from './resume.js';
import type { Services } from './routes/types.js';

/** How many commits and files the prompt lists; past that it says how many more. */
const LISTED = 20;
/** How long a flight stopped for its handoff may take to exit. */
const STOP_WAIT_MS = 15_000;

function listed(items: readonly string[], total = items.length): string[] {
  const shown = items.slice(0, LISTED).map((i) => `- ${i}`);
  return total > shown.length ? [...shown, `- and ${total - shown.length} more`] : shown;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * The first prompt for the new flight. `where` is the old flight's folder, or a new worktree cut
 * from its last commit, which its uncommitted changes are not in, or its folder set up again on
 * another computer (#687). Pure.
 */
export function handoffPrompt(
  flight: Pick<FlightInfo, 'cwd' | 'name' | 'touched' | 'issue' | 'summary'>,
  git: GitSummary | null,
  lastMessage: string | undefined,
  where: 'same' | 'worktree' | 'computer',
): string {
  const parts: string[] = [];
  const name = flight.name ? ` ("${flight.name}")` : '';
  parts.push(
    where === 'same'
      ? `You are taking over work from an earlier Claude Code session${name} in this folder. You have none of its conversation, only the notes below.`
      : where === 'computer'
        ? `You are taking over work from an earlier Claude Code session${name}, moved to this folder from another computer. You have none of its conversation, only the notes below.`
        : `You are continuing work from an earlier Claude Code session${name}, in a new worktree cut from its last commit. You have none of its conversation, only the notes below.`,
  );
  if (flight.issue !== undefined) parts.push(`It was working on GitHub issue #${flight.issue}.`);
  if (git) {
    const { branch, staged, unstaged } = git.status;
    const from = where === 'worktree' ? 'Its branch' : 'Branch';
    parts.push(
      `${from}: ${branch ?? 'none (detached HEAD)'}${git.ahead && git.base ? `, ${plural(git.commits.length, 'commit')} ahead of ${git.base}` : ''}.`,
    );
    if (git.commits.length > 0) {
      const shown = git.ahead ? git.commits : git.commits.slice(0, 5);
      parts.push(
        [
          git.ahead ? 'Its commits, newest first:' : 'Recent commits, newest first:',
          ...listed(shown.map((c) => `${c.short} ${c.subject}`)),
        ].join('\n'),
      );
    }
    // A file both staged and changed since is one file here.
    const changed = new Map([...staged, ...unstaged].map((f) => [f.path, f.kind]));
    if (changed.size > 0) {
      const total = Math.max(changed.size, git.totals.staged, git.totals.unstaged);
      parts.push(
        [
          where === 'worktree'
            ? `Uncommitted changes left in ${flight.cwd}, not in this worktree:`
            : 'Uncommitted changes:',
          ...listed(
            [...changed].map(([path, kind]) => `${path} (${kind})`),
            total,
          ),
        ].join('\n'),
      );
    }
  }
  if (flight.touched?.length) {
    parts.push(['Files it edited:', ...listed(flight.touched)].join('\n'));
  }
  const last = lastMessage?.trim() || flight.summary?.trim();
  if (last) {
    parts.push(
      ['Its last message was:', ...last.split(/\r?\n/).map((l) => `> ${l}`.trimEnd())].join('\n'),
    );
  }
  parts.push(
    'Check the state for yourself first (git status, git log, and any files listed above). Then tell me in a few lines where the work stands and what is left, and wait for my go-ahead.',
  );
  return parts.join('\n\n');
}

/** Why a flight cannot be handed off, or null: the user's own ordinary flights can. */
export function handoffRefusal(flight: FlightInfo): string | null {
  if (flight.role || flight.constellation || flight.signIn) {
    return "Only one of your own flights can be handed off, not the Assistant, a mission's flight, or the sign-in.";
  }
  return flight.worktreeRemoved ? worktreeGone(flight) : null;
}

const refuse = (flight: FlightInfo): void => {
  const why = handoffRefusal(flight);
  if (why) throw new FlightError(why);
};

/** What the dialog opens with: a prompt for each place the new flight may start in. */
export async function handoffDraft(
  { registry, git }: Pick<Services, 'registry' | 'git'>,
  id: string,
): Promise<HandoffDraft> {
  const flight = registry.info(id);
  refuse(flight);
  const summary = await git.summary(flight.cwd, flight.worktree?.base);
  const last = registry.lastMessage(id);
  return {
    same: handoffPrompt(flight, summary, last, 'same'),
    worktree: summary?.commits.length ? handoffPrompt(flight, summary, last, 'worktree') : null,
    uncommitted: summary
      ? new Set([...summary.status.staged, ...summary.status.unstaged].map((f) => f.path)).size
      : 0,
  };
}

/** Stop the flight if it runs, and wait until its process has gone. */
export async function stopped(
  registry: FlightRegistry,
  id: string,
  /** What did not happen if it does not stop, for the message. */
  so: string,
  waitMs = STOP_WAIT_MS,
): Promise<void> {
  if (registry.info(id).exit) return;
  registry.stop(id);
  const until = Date.now() + waitMs;
  while (!registry.info(id).exit) {
    if (Date.now() > until) {
      throw new FlightError(`The flight did not stop in time, so ${so}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Start the new flight, with the old one's claude flags. In the same folder, the old flight is
 * stopped first and stays in the list, still resumable: two sessions never edit one folder at
 * once because of a handoff. In a new worktree, cut from the old flight's last commit, the old
 * one is left as it is.
 */
export async function handOff(
  services: Pick<
    Services,
    'registry' | 'recent' | 'settings' | 'worktrees' | 'worktreeRepos' | 'git'
  > &
    RepoDefaultsSource,
  id: string,
  body: HandoffRequest,
  waitMs = STOP_WAIT_MS,
): Promise<FlightInfo> {
  const { registry } = services;
  const old = registry.info(id);
  refuse(old);
  const { prompt, name } = body;
  if (body.branch !== undefined) {
    const head = (await services.git.summary(old.cwd, old.worktree?.base))?.commits[0];
    if (!head) throw new FlightError('This flight is not in a git repository with a commit.');
    // An existing branch would be checked out as it is, without the old flight's commits.
    if ((await services.git.branches(old.cwd)).includes(body.branch)) {
      throw new FlightError(
        `The branch ${body.branch} already exists. Give the new one another name.`,
      );
    }
    return createFlight(services, {
      cwd: recentFolder(old),
      name,
      prompt,
      args: old.args,
      worktree: { branch: body.branch, base: head.sha },
      ...(old.issue !== undefined ? { issue: old.issue } : {}),
    });
  }
  // Before anything is stopped: a folder that is gone would leave no flight at all.
  await registry.requireFolder(old.cwd);
  await stopped(registry, id, 'the new one was not started', waitMs);
  const { startedBy: _the, color: _its, ...kept } = restartOptions(old);
  return startFlight(
    services,
    old.cwd,
    { ...kept, name, prompt },
    {
      still: () => {
        // Closed is fine; its worktree removed, or another flight in it by now, is not.
        const now = registry.list().find((f) => f.id === id);
        if (now?.worktreeRemoved) throw new FlightError(worktreeGone(now));
        const running = runningInWorktree(registry, old);
        if (running) {
          throw new FlightError(
            `${running.name ?? 'another flight'} is running in this flight's worktree now`,
          );
        }
      },
      take: () => {},
    },
  );
}
