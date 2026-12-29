// Per-repo defaults (docs/SPEC.md, Settings, Repos; #511): what the user keeps for a repo they
// work in often, saved in the app's data folder (repo-defaults.json), never in the repo itself.
import { z } from 'zod';
import { ABSOLUTE_PATH, MAX_MEMBER_CAP, PERMISSION_MODES } from './limits.js';
import { BranchName } from './protocol.js';
import { MAX_REPO_SETUP, MAX_WORKTREE_FILES, WorktreeFile } from './worktree-setup.js';

/** How many repos keep defaults. */
export const MAX_REPO_DEFAULTS = 100;
/** The longest standing instructions for a repo's Flight Director. */
export const MAX_REPO_INSTRUCTIONS = 4000;
/** The longest test command, as a mission's own. */
export const MAX_REPO_TEST_COMMAND = 500;

const AbsolutePath = z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path');

const repoDefaultsShape = {
  /** The branch worktree launches and missions start from, when a start does not say. */
  base: BranchName.optional(),
  /** Where this repo's launch and mission worktrees go, in place of Settings, Worktrees. */
  worktreeRoot: AbsolutePath.optional(),
  /** A mission's test command. */
  testCommand: z.string().trim().min(1).max(MAX_REPO_TEST_COMMAND).optional(),
  /** A mission's member cap. */
  cap: z.number().int().min(1).max(MAX_MEMBER_CAP).optional(),
  /** The permission mode for launches and missions here. */
  mode: z.enum(PERMISSION_MODES).optional(),
  /** Standing instructions for the Flight Director of every mission in this repo. */
  instructions: z.string().trim().min(1).max(MAX_REPO_INSTRUCTIONS).optional(),
  /** Gitignored files and folders the daemon copies into each new worktree (#639). */
  copyFiles: z.array(WorktreeFile).min(1).max(MAX_WORKTREE_FILES).optional(),
  /** What Claude runs first in each new worktree, such as `pnpm install` (#639). */
  setup: z.string().trim().min(1).max(MAX_REPO_SETUP).optional(),
  /** New flights and missions here start without the user's own MCP servers (#777). */
  noMcp: z.literal(true).optional(),
};

/**
 * One repo's defaults, as a request sets them: every field optional, an unset one changes
 * nothing, and a key it does not know is refused.
 */
export const RepoDefaults = z.object(repoDefaultsShape).strict();
export type RepoDefaults = z.infer<typeof RepoDefaults>;

/**
 * A repo's defaults as saved: keyed by the repo's root, as git names it. Read with keys it does
 * not know left out, not refused: a field a newer build wrote does not drop the repo's whole
 * entry, its worktree folder with it (#621).
 */
export const RepoDefaultsEntry = z.object({ ...repoDefaultsShape, repo: AbsolutePath });
export type RepoDefaultsEntry = z.infer<typeof RepoDefaultsEntry>;

/** repo-defaults.json. */
export const RepoDefaultsState = z.object({
  repos: z.array(RepoDefaultsEntry).max(MAX_REPO_DEFAULTS),
});
export type RepoDefaultsState = z.infer<typeof RepoDefaultsState>;

/**
 * What `GET /repo-defaults` answers: the saved defaults, and the other repos the user has used
 * (recent folders, launch worktrees, missions), by their roots, for Settings, Repos to list.
 */
export const RepoDefaultsList = RepoDefaultsState.extend({
  used: z.array(z.string().max(1024)).max(200),
});
export type RepoDefaultsList = z.infer<typeof RepoDefaultsList>;

/** `PUT /repo-defaults`: one repo's defaults, all of them; any folder in the repo names it. */
export const SetRepoDefaultsRequest = z.object({ repo: AbsolutePath, defaults: RepoDefaults });
export type SetRepoDefaultsRequest = z.infer<typeof SetRepoDefaultsRequest>;

/** Whether a repo's defaults set nothing. */
export function noRepoDefaults(d: RepoDefaults): boolean {
  return Object.values(d).every((v) => v === undefined);
}
