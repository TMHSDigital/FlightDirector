// What a repo's new worktrees get (docs/SPEC.md, Settings, Repos; #639): files to copy into them,
// and a setup step for Claude to run first.
import { z } from 'zod';

/** The most files and folders a repo lists to copy into its new worktrees (#639). */
export const MAX_WORKTREE_FILES = 20;
/** The longest setup step, as a test command. */
export const MAX_REPO_SETUP = 500;

/**
 * A file or folder to copy into a repo's new worktrees (#639): one literal path inside the repo,
 * never a pattern, never with `..` or a drive, and never in `.git` (nor its short name `git~1`).
 * A part ending in a dot or a space is refused, since Windows drops those: `.. ` and `.git.`.
 */
export const WorktreeFile = z
  .string()
  .max(260)
  .refine(
    (p) =>
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused
      !/[<>:"|?*\u0000-\u001f]/.test(p) &&
      p.split(/[\\/]/).every((part) => part !== '' && !/[. ]$/.test(part)) &&
      !p.split(/[\\/]/).some((part) => /^(\.git|git~\d+)$/i.test(part)),
    'must be a path inside the repo, not in .git, with no .. or wildcards',
  );

/** A listed file a new worktree did not get, with why in a few words (#639). */
export const NotCopied = z.object({ path: z.string().max(260), why: z.string().max(300) });
export type NotCopied = z.infer<typeof NotCopied>;

/** A first prompt that starts with the repo's setup step (#639): Claude runs it, never the daemon. */
export function setupFirst(setup: string, prompt?: string): string {
  return `Before anything else, run this repo's setup step in this new worktree: ${setup}\n\n${
    prompt ?? 'Then say in a line how it went, and wait for me.'
  }`;
}
