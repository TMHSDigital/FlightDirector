const described = (worktree: { path: string; branch: string | null }, warning?: string) => {
  const kept = `${worktree.branch ? `\n\nThe branch ${worktree.branch} is kept.` : ''}${warning ? `\n\n${warning}` : ''}`;
  return `the worktree folder\n${worktree.path}${kept}`;
};

/**
 * Removing a worktree deletes a folder, so it always asks first, and again with a warning if the
 * worktree has uncommitted changes. The branch is kept either way. `remove` resolves to 0 once
 * removed, or to the count of uncommitted files that kept it. Resolves to whether it was removed.
 */
export async function confirmRemoveWorktree(
  worktree: { path: string; branch: string | null },
  remove: (force: boolean) => Promise<number>,
  /** Said after the branch line, such as a constellation member's unmerged work. */
  warning?: string,
): Promise<boolean> {
  if (!window.confirm(`Delete ${described(worktree, warning)}`)) return false;
  return removeWorktreeAsked(worktree, remove, warning);
}

/**
 * The removal once the first question is answered Yes (a flight's row asks it in place, #207).
 * Uncommitted changes are data that would be lost, so that question stays a dialog.
 */
export async function removeWorktreeAsked(
  worktree: { path: string; branch: string | null },
  remove: (force: boolean) => Promise<number>,
  warning?: string,
): Promise<boolean> {
  const changes = await remove(false);
  if (changes === 0) return true;
  const files = changes === 1 ? '1 file has' : `${changes} files have`;
  if (
    !window.confirm(
      `${files} uncommitted changes that will be lost. Delete ${described(worktree, warning)}`,
    )
  ) {
    return false;
  }
  await remove(true);
  return true;
}

/** The worktrees Remove clean worktrees takes: no running flight in it, and nothing uncommitted. */
export function cleanWorktrees<T extends { inUse: boolean; changes: number | null }>(
  trees: readonly T[],
): T[] {
  return trees.filter((t) => !t.inUse && t.changes === 0);
}

/**
 * Remove every clean worktree after one question (#364), three at a time. Never with force: one
 * that has changes by now is kept, as is one the daemon refuses, and each is named in the result.
 * Null when the user says no.
 */
export async function removeCleanWorktrees<T extends { path: string }>(
  trees: readonly T[],
  remove: (tree: T) => Promise<number>,
): Promise<{ removed: number; kept: string[] } | null> {
  if (trees.length === 0) return { removed: 0, kept: [] };
  const what = trees.length === 1 ? '1 worktree folder' : `${trees.length} worktree folders`;
  if (!window.confirm(`Delete ${what} with no uncommitted changes? Their branches are kept.`)) {
    return null;
  }
  let removed = 0;
  const kept: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < trees.length) {
      const tree = trees[next++] as T;
      try {
        const changes = await remove(tree);
        if (changes === 0) removed++;
        else kept.push(`${tree.path} (${changes} uncommitted)`);
      } catch (err) {
        kept.push(`${tree.path} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, trees.length) }, worker));
  return { removed, kept };
}
