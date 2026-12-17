// What a link or picture in a Markdown preview (#644) leads to. Pure, so it can be tested.

/** Where a link goes from the file the preview shows. */
export type MarkdownLink =
  /** Another file of the flight's root, root-relative with forward slashes: opened in the Files view. */
  | { kind: 'file'; path: string }
  /** A page on GitHub: opened in the browser, the one site the app opens. */
  | { kind: 'github'; url: string }
  /** Anything else (another site, an anchor, a path out of the root): shown, not followed. */
  | { kind: 'off'; url: string };

/**
 * Where `href` leads from the Markdown file at `from` (root-relative). A relative path is taken
 * from the file's folder, and must stay inside the root.
 */
export function resolveLink(from: string, href: string): MarkdownLink {
  const url = href.trim();
  if (/^https:\/\/github\.com(\/|$)/i.test(url)) return { kind: 'github', url };
  // Another scheme (http:, mailto:, data:, javascript:...), a path from a drive or a share, or an
  // anchor in this file.
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//') || url.startsWith('#')) {
    return { kind: 'off', url };
  }
  const bare = url.split(/[?#]/)[0] ?? '';
  if (!bare) return { kind: 'off', url };
  let decoded: string;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    return { kind: 'off', url };
  }
  const parts = decoded.startsWith('/')
    ? []
    : from
        .split('/')
        .slice(0, -1)
        .filter((p) => p !== '' && p !== '.');
  for (const part of decoded.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return { kind: 'off', url };
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? { kind: 'file', path: parts.join('/') } : { kind: 'off', url };
}

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Text with its character references (&amp;, &#39;, &#x2014;) turned into the characters. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code =
        ref[1] === 'x' || ref[1] === 'X'
          ? Number.parseInt(ref.slice(2), 16)
          : Number.parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[ref.toLowerCase()] ?? whole;
  });
}
