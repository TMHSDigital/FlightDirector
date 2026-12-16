// Cloning a repository into a new folder (docs/SPEC.md, Launches; #102). The daemon's one git
// write that reaches the network: a fixed `git clone` argument array, the URL after `--`, only the
// https and ssh transports. These checks run in the page (to say what is wrong as it is typed) and
// again in the daemon, which never trusts the page.
import { z } from 'zod';
import { ABSOLUTE_PATH } from './limits.js';
import { trimChars } from './trim.js';

/** An scp-like ssh address: user@host:path, as GitHub, GitLab, and others give it. */
const SCP_LIKE = /^[A-Za-z0-9._-]+@[A-Za-z0-9][A-Za-z0-9.-]*:(?!-)[^\s:][^\s]*$/;

/**
 * Whether Clone takes this URL: `https://host/owner/repo`, `ssh://[user@]host/path`, or
 * `user@host:path`. Never one that starts with `-` (git would read it as an option), one with
 * `::` (git's `ext::` and other remote helpers run commands), a host that starts with `-` or `.`,
 * whitespace or control characters,
 * or any other transport (`file`, `git`, `http`).
 */
export function validCloneUrl(url: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused
  if (url.startsWith('-') || url.includes('::') || /[\s\u0000-\u001f\u007f]/.test(url))
    return false;
  if (SCP_LIKE.test(url)) return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'ssh:') return false;
  if (!parsed.hostname || parsed.hostname.startsWith('-')) return false;
  return parsed.pathname.replace(/\/+$/, '').split('/').filter(Boolean).length > 0;
}

/** The repository's name from its URL, for the folder it is cloned into: `repo` of `.../repo.git`. */
export function repoNameFromUrl(url: string): string {
  const last =
    trimChars(url, '/\\')
      .split(/[/:\\]/)
      .at(-1) ?? '';
  return last.replace(/\.git$/i, '');
}

/**
 * The folder above `folder`, where a recent folder's siblings go, without node:path (the renderer
 * has none). A top-level folder's parent is its drive root (`C:\work` gives `C:\`), and a root
 * is its own parent: a drive (`D:\`), a share (`\\server\share`), or `/`.
 */
export function parentFolder(folder: string): string {
  const sep = folder.includes('\\') ? '\\' : '/';
  // The root: a share (\\server\share), a drive (C:), or / (empty, the rest starts with it).
  const unc = /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.exec(folder)?.[0];
  const root = unc ?? /^[A-Za-z]:/.exec(folder)?.[0] ?? (folder.startsWith('/') ? '' : null);
  if (root === null) return folder;
  const parts = folder.slice(root.length).split(/[\\/]/).filter(Boolean);
  parts.pop();
  if (unc) return [root, ...parts].join(sep);
  return `${root}${sep}${parts.join(sep)}`;
}

/**
 * Windows' reserved device names, with any extension (the part before the first dot is what
 * Windows looks at): COM and LPT with a superscript digit too, and the console's CONIN$ and
 * CONOUT$ (#615). `\d` would match ASCII digits only.
 */
export const RESERVED_DEVICE_NAME =
  /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** Whether a new folder may have this name: one plain folder name Windows accepts. */
export function validFolderName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 100 &&
    name !== '.' &&
    name !== '..' &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused
    !/[<>:"/\\|?*\u0000-\u001f]/.test(name) &&
    !/[. ]$/.test(name) &&
    !RESERVED_DEVICE_NAME.test(name)
  );
}

export const CloneRequest = z.object({
  url: z.string().trim().max(2000).refine(validCloneUrl, 'must be an https or ssh git URL'),
  /** The folder the clone goes into: it must exist. */
  parent: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'),
  /** The new folder's name, inside `parent`: it must not exist yet. */
  folder: z.string().refine(validFolderName, 'must be a plain folder name'),
});
export type CloneRequest = z.infer<typeof CloneRequest>;

/** A clone's progress, as `GET /clone/<id>` answers it. */
export const CloneStatus = z.object({
  id: z.string(),
  state: z.enum(['cloning', 'done', 'failed', 'cancelled']),
  /** What git is doing ("Receiving objects"), or null before it says. */
  phase: z.string().max(100).nullable(),
  /** How far that step is, 0 to 100, or null when git gives no number. */
  percent: z.number().min(0).max(100).nullable(),
  /** The folder the clone goes into. */
  path: z.string(),
  /** Why it failed, in plain words. */
  error: z.string().max(2000).nullable(),
});
export type CloneStatus = z.infer<typeof CloneStatus>;

/** One of the user's GitHub repositories, for Clone's list (`GET /github/repos`). */
export const GitHubRepo = z.object({
  name: z.string().max(200),
  url: z.string().max(2000),
  sshUrl: z.string().max(2000),
  private: z.boolean(),
  description: z.string().max(1000).nullable(),
});
export type GitHubRepo = z.infer<typeof GitHubRepo>;

/** How many repositories Clone's list holds. */
export const MAX_GITHUB_REPOS = 100;

export const GitHubRepoList = z.object({
  repos: z.array(GitHubRepo).max(MAX_GITHUB_REPOS),
  /** Why there is no list (gh missing or not signed in), or null. */
  error: z.string().max(500).nullable(),
});
export type GitHubRepoList = z.infer<typeof GitHubRepoList>;
