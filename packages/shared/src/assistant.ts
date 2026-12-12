// The Assistant's quick actions (docs/SPEC.md, Assistant): saved prompts the user starts with one
// click. Built-in ones can be hidden and the user adds their own, as with mission templates.
import type { QuickActionGroup, Settings } from './settings.js';

export interface QuickAction {
  /** A built-in one's id; the user's own have none. */
  id?: string;
  name: string;
  /**
   * What is typed to the Assistant. `{flight}` is the flight the user was last in and `{repo}`
   * its folder. One that ends with `...` is left for the user to finish before it is sent.
   */
  prompt: string;
  /** The group it is shown in; the user's own go in Yours unless they pick another. */
  group?: QuickActionGroup;
}

export const ASSISTANT_QUICK_ACTIONS: readonly Required<QuickAction>[] = [
  // Board
  {
    id: 'whats-next',
    group: 'Board',
    name: "What's next?",
    prompt:
      "What's next on the board? Read what changed since your last check with changes_since (pass the cursor you kept; without one, read app_status first). For every flight that finished, failed, or exited since then, and every idle flight changes_since lists as still undecided, work out what it did (its last message, and flight_detail when that is unclear) and what would come next: more work on the same thing, the next open issue in its repo, committing and pushing, a review, or nothing. Group flights that call for the same next step into one question (for example: these 9 finished their issues in acme/api, start each on the next open issue?). Then ask me with the AskUserQuestion tool, at most 4 questions in a round, most urgent first, each with 2 to 4 concrete options and the one you recommend first, and always Leave it and Ask me later among the options for an idle flight. Record Leave it and Ask me later with set_followup. Carry out the other answers within your limits: prompt_flights for the same prompt to many flights, and start_launch with issue for new issue work, never two flights on one issue. Flights that need me (a permission or a question) come first and are only pointed to: I answer those myself. Keep the cursor changes_since returns for the next check. If nothing changed and nothing is idle, say Nothing new and stop.",
  },
  {
    id: 'needs-me',
    group: 'Board',
    name: 'What needs me?',
    prompt:
      'What needs me right now? Check every flight and mission: permission cards, plans to approve, flights that stopped to ask, and anything that failed. Report most urgent first, one line each. Then, for each thing that needs a decision from me and that you can carry out, ask me with the AskUserQuestion tool, never as a numbered list for me to answer in text: one question for each, naming the flight or mission, with 2 to 4 concrete options and the one you recommend first, marked (Recommended). When I have answered, carry out each answer. For what only I can decide in the app, say where.',
  },
  {
    id: 'today',
    group: 'Board',
    name: 'Summarize today',
    prompt:
      'Summarize what every flight did today: one or two lines each, what it finished, and what is still open.',
  },
  {
    id: 'unstick',
    group: 'Board',
    name: 'Unstick flights',
    prompt:
      'Which flights are stuck? Look for flights waiting on me (a permission or a question), turns that ended on an error, usage limits, flights signed out of Claude Code, and flights whose hooks are missing. For each, say in one line what it needs and who must do it. For what you can fix within your limits (resuming an exited flight, sending a first prompt that never went out), ask me with the AskUserQuestion tool, recommended answer first, then do it. For what only I can do, say where in the app.',
  },
  {
    id: 'tests',
    group: 'Board',
    name: "Check every flight's tests",
    prompt:
      'Ask every flight that is idle or done whether its tests pass, by prompting each one to run them and report. Then tell me which pass and which fail.',
  },
  // Wrap up
  {
    id: 'tidy',
    group: 'Wrap up',
    name: 'Tidy up finished flights',
    prompt:
      'Which flights have finished and are just sitting there? List them with what each one did, then ask me before closing any of them.',
  },
  {
    id: 'wrap-up',
    group: 'Wrap up',
    name: 'Wrap up finished work',
    prompt:
      'For every finished flight, check with flight_detail whether its work is committed and pushed (its git summary). Group the flights by what is left: uncommitted changes, commits not pushed, a branch with no pull request, or nothing. Ask me with the AskUserQuestion tool what each group should do (commit, push, open a pull request, or leave it), recommended answer first. Then prompt each flight to do its own git work: you never run git yourself.',
  },
  // Issues
  {
    id: 'issues-triage',
    group: 'Issues',
    name: 'Triage issues',
    prompt:
      'Triage the open GitHub issues of {repo}. Read them with list_issues, and issue_detail for any that are unclear. Propose, grouped: labels to add, duplicates to close, ones that look already fixed, ones that need more information, and an order to work the rest in. Ask me with the AskUserQuestion tool what to apply, recommended answer first. Then have one flight in {repo} apply it with gh (start one if none is idle there): you never change issues yourself.',
  },
  {
    id: 'issues-next',
    group: 'Issues',
    name: 'Work the next issue',
    prompt:
      "Pick the most important open GitHub issue of {repo} that no flight is working on (app_status shows each flight's issue). Read it with issue_detail, and tell me in two lines what it is and how a flight would go about it. Ask me with the AskUserQuestion tool whether to start it, recommended answer first. On yes, start one flight in {repo} with start_launch: its own worktree on the branch issue-<n>, issue set to its number, and a first prompt to read the issue with gh issue view <n> --comments, fix it with tests, and commit with the issue number in the message.",
  },
  {
    id: 'issues-parallel',
    group: 'Issues',
    name: 'Work several issues at once...',
    prompt:
      'Pick the open GitHub issues of {repo} that no flight is working on and that can be done independently, and start one flight per issue: each in its own worktree on the branch issue-<n>, with issue set, and a first prompt to read its issue with gh, fix it with tests, and commit with the issue number. Ask me with the AskUserQuestion tool to confirm the list first. How many: ...',
  },
  {
    id: 'issues-file',
    group: 'Issues',
    name: 'File issues for loose ends',
    prompt:
      'Read the last messages of the flights that finished (changes_since or app_status) for work they left undone, bugs they found and did not fix, and follow-ups they suggested. Make one list per repo, one line each, and ask me with the AskUserQuestion tool which to file, recommended answer first. Then have one flight in each repo file them with gh issue create, each with a clear title and what the flight found: you never file issues yourself.',
  },
  {
    id: 'issues-close',
    group: 'Issues',
    name: 'Close fixed issues',
    prompt:
      'Which open GitHub issues of {repo} look fixed? Look for flights on an issue-<n> branch that finished, and commits that name an issue. List each with why you think it is fixed, and ask me with the AskUserQuestion tool which to close, recommended answer first. Then have one flight in {repo} close them with gh, each with a comment naming the commit that fixed it: you never close issues yourself.',
  },
  // Missions
  {
    id: 'mission',
    group: 'Missions',
    name: 'Plan a mission for...',
    prompt: 'Start a mission in {repo} for this goal: ...',
  },
  {
    id: 'mission-issues',
    group: 'Missions',
    name: 'Mission from open issues',
    prompt:
      'Read the open GitHub issues of {repo} with list_issues and pick a coherent set a crew could do together (related, independent of the rest, not being worked on by a flight). Tell me which and why in a few lines, and ask me with the AskUserQuestion tool whether to start a mission on them, recommended answer first. On yes, start the mission with a goal that names each issue by number. I still approve its plan in the app.',
  },
  {
    id: 'mission-report',
    group: 'Missions',
    name: 'Mission report',
    prompt:
      'Report on every mission that is not over: its phase, its members and what each is doing, anything blocking it, and what waits on me (a plan to approve, permission cards). One short paragraph per mission, most urgent first.',
  },
  // Upkeep
  {
    id: 'issue',
    group: 'Upkeep',
    name: 'Start a flight on an issue...',
    prompt: 'In {repo}, start a flight in its own worktree on issue ...',
  },
  {
    id: 'health',
    group: 'Upkeep',
    name: 'Health check',
    prompt:
      'Check the health of {repo}: have one flight there (start one if none is idle) run its tests, its lint, and a dependency audit, and report. Then tell me what fails, grouped by kind, and ask me with the AskUserQuestion tool what to do about each group, recommended answer first.',
  },
];

/** The quick actions to show: the user's own first, then the built-in ones they have not hidden. */
export function quickActions(settings: Settings): QuickAction[] {
  const hidden = new Set(settings.assistant?.hiddenQuickActions ?? []);
  return [
    ...(settings.assistant?.quickActions ?? []),
    ...ASSISTANT_QUICK_ACTIONS.filter((a) => !hidden.has(a.id)),
  ];
}

/**
 * A quick action's prompt with its placeholders filled in, and whether to send it or leave it for
 * the user to finish (it ended with `...`). Null when it uses a placeholder there is no value for.
 * A value is put in as it is, on one line: it is the user's own flight name or folder.
 */
export function fillQuickAction(
  prompt: string,
  at: { flight?: string | undefined; repo?: string | undefined },
): { text: string; send: boolean } | null {
  let missing = false;
  const filled = prompt.replace(/\{(flight|repo)\}/g, (_all, key: 'flight' | 'repo') => {
    const value = at[key]?.replace(/\s+/g, ' ').trim();
    if (!value) missing = true;
    return value ?? '';
  });
  if (missing) return null;
  const open = /\.\.\.\s*$/.test(filled);
  return { text: open ? filled.replace(/\.\.\.\s*$/, '') : filled, send: !open };
}

/** The quick action a repeat names: a built-in id, or the name of one of the user's own. */
export function quickActionByKey(settings: Settings, key: string): QuickAction | null {
  return quickActions(settings).find((a) => (a.id ?? a.name) === key) ?? null;
}

/** Why this quick action cannot repeat, or null when it can (with `repo` for its `{repo}`). */
export function repeatRefusal(action: QuickAction, repo: string | undefined): string | null {
  if (/\{flight\}/.test(action.prompt)) {
    return 'it works on the flight you were last in, which a repeat cannot know';
  }
  if (/\.\.\.\s*$/.test(action.prompt)) return 'it is left for you to finish before it is sent';
  if (/\{repo\}/.test(action.prompt) && !repo) return 'it needs a repo: pick one for the repeat';
  return null;
}
