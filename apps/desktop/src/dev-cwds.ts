import path from 'node:path';

/**
 * Folders to start dev flights in, from FD_DEV_CWD: zero or more paths separated by the platform
 * path delimiter (`;` on Windows). Entries are resolved against `base` (which also normalizes
 * them) and deduplicated. Unset or blank means no dev flights, and so does the installed app
 * (`packaged`): a shell where pnpm dev ran must not start flights in it.
 */
export function parseDevCwds(
  value: string | undefined,
  base: string,
  packaged: boolean,
  p: path.PlatformPath = path,
): string[] {
  if (packaged) return [];
  const cwds = (value ?? '')
    .split(p.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => p.resolve(base, entry));
  return [...new Set(cwds)];
}
