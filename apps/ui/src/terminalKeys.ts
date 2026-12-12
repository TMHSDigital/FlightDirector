/**
 * An https://github.com link in terminal text, without trailing punctuation: the only links a
 * tile underlines, since Electron main opens no others.
 */
export const GITHUB_LINK = /https:\/\/github\.com\/[^\s"'<>()]*[^\s"'<>().,;:!?]/;

/** Control characters a paste may not carry: all of C0 but tab and line breaks, DEL, and C1. */
const PASTE_CONTROLS = /[\p{Cc}]/gu;
const PASTE_KEEPS = /[\t\n\r]/;

/**
 * Clipboard text as a tile pastes it: without escape and other control characters, so a hidden
 * `ESC[201~` cannot end the bracketed paste early and send the rest to Claude as typed keys
 * (Enter, Shift+Tab), as other terminals also strip them.
 */
export function pasteText(text: string): string {
  return text.replace(PASTE_CONTROLS, (c) => (PASTE_KEEPS.test(c) ? c : ''));
}

/** The parts of a keyboard event the terminal's key handler looks at. */
export interface KeyEventLike {
  type: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/**
 * What a key press in a tile does with the clipboard: 'copy' the selection, 'paste' clipboard
 * text, 'pasteOrSend' (paste the text, or send the key to Claude when the clipboard has none), or
 * 'send' the key to Claude as usual. Ctrl+C (or Ctrl+Shift+C) copies only while text is selected,
 * like Windows Terminal; with nothing selected it still interrupts Claude. Ctrl+Shift+V pastes
 * text. Ctrl+V pastes text as in Windows Terminal; with an image on the clipboard and no text it
 * still reaches Claude, for a Claude Code that pastes images with it (Alt+V always reaches it).
 */
export function clipboardAction(
  e: KeyEventLike,
  hasSelection: boolean,
): 'copy' | 'paste' | 'pasteOrSend' | 'send' {
  if (e.type !== 'keydown' || !e.ctrlKey || e.altKey || e.metaKey) return 'send';
  const key = e.key.toLowerCase();
  if (key === 'c' && hasSelection) return 'copy';
  if (key === 'v') return e.shiftKey ? 'paste' : 'pasteOrSend';
  return 'send';
}

/** What Ctrl+V is to a terminal: the byte a tile sends Claude when it has no text to paste. */
export const CTRL_V = '\u0016';

/**
 * Dropped files' paths as typed into a terminal, as Windows Terminal does: one after another,
 * each in double quotes when it holds a space or a character a shell reads (#302).
 */
export function droppedPaths(paths: readonly string[]): string {
  return paths
    .filter((p) => p !== '')
    .map((p) => (/[\s&()^;,'`!%=]/.test(p) ? `"${p}"` : p))
    .join(' ');
}

/** One file path a terminal line mentions, with the line after it, and where it is in the line. */
export interface PathMention {
  /** The path as written: slashes or backslashes, relative or absolute. */
  path: string;
  /** From `path:42` or `path:42:7`. */
  line?: number;
  /** Its first and last character, 0-based, in the line's text. */
  start: number;
  end: number;
}

// A path with a folder and a file name that has an extension (src/routes/login.ts,
// D:\shop\src\x.ts, ./README.md), and an optional :line or :line:col. Never a URL.
const PATH_MENTION =
  /(?<![\w/\\:.-])((?:[A-Za-z]:[\\/]|\.{1,2}[\\/])?(?:[\w.@-]+[\\/])+[\w@-][\w.@-]*\.\w+)(?::(\d+)(?::\d+)?)?/g;

/**
 * The file paths a line of terminal text mentions, for the tile's file links (#345). Only shapes:
 * the board checks each against the flight's own files before it is a link. Pure.
 */
export function pathMentions(text: string): PathMention[] {
  const out: PathMention[] = [];
  for (const m of text.matchAll(PATH_MENTION)) {
    const path = m[1] as string;
    if (/^[a-z]+:\/\//i.test(text.slice(Math.max(0, (m.index ?? 0) - 8), (m.index ?? 0) + 3))) {
      continue;
    }
    const line = m[2] ? Number(m[2]) : undefined;
    const start = m.index ?? 0;
    out.push({
      path,
      ...(line && line > 0 ? { line } : {}),
      start,
      end: start + m[0].length - 1,
    });
  }
  return out;
}

/** A flight's files for its tile's links: its root, and each root-relative path by its key. */
export interface FileLinkList {
  root: string;
  byKey: Map<string, string>;
}

const linkKey = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();

export function fileLinkList(root: string, paths: readonly string[]): FileLinkList {
  return { root, byKey: new Map(paths.map((p) => [linkKey(p), p])) };
}

/**
 * The flight's own file a mentioned path names, root-relative, or null when it names none of
 * them: an absolute path counts only inside the root. Windows paths ignore case. Pure.
 */
export function fileLinkTarget(list: FileLinkList, mentioned: string): string | null {
  let key = linkKey(mentioned);
  const root = `${linkKey(list.root).replace(/\/+$/, '')}/`;
  if (/^[a-z]:\//.test(key)) {
    if (!key.startsWith(root)) return null;
    key = key.slice(root.length);
  }
  return list.byKey.get(key) ?? null;
}

/** The cells of one terminal line, as xterm's IBufferLine gives them. */
interface CellLine {
  length: number;
  getCell(x: number): { getChars(): string; getWidth(): number } | undefined;
}

/**
 * For each character of the line's text (translateToString), the column its cell is in: a wide
 * character (CJK, fullwidth) is one character in two cells, so after one the two differ (#428).
 */
export function cellColumns(line: CellLine): number[] {
  const out: number[] = [];
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x);
    // The second half of a wide character has no text of its own.
    if (!cell || cell.getWidth() === 0) continue;
    const chars = cell.getChars() || ' ';
    for (let i = 0; i < chars.length; i++) out.push(x);
  }
  return out;
}
