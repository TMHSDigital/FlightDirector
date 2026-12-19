import { imageType } from '@fd/shared';
import { marked, type Token, type Tokens } from 'marked';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { decodeEntities, resolveLink } from './markdownLinks';

/** What a preview needs from the Files view: opening files and reading pictures. */
export interface MarkdownHost {
  /** The Markdown file's own path, root-relative, which its links are taken from. */
  path: string;
  /** Open another file of the flight's root in the Files view. */
  openFile: (path: string) => void;
  /** A picture under the flight's root, as its bytes. */
  readImage: (path: string) => Promise<Blob>;
  /** HTML for a code block with its syntax colored, from the editor's own colorizer; none leaves it plain. */
  colorize?: (code: string, lang: string) => Promise<string>;
}

/**
 * A Markdown file rendered (#644). Parsed with marked's lexer only, then drawn as React elements:
 * no HTML from the file is ever put in the page. HTML in the file shows as its text, a link opens
 * another file of the flight's root (or a GitHub page) only, and a picture is read from the
 * flight's root, never fetched from the web.
 */
export function MarkdownView({ text, host }: { text: string; host: MarkdownHost }) {
  const tokens = useMemo(() => marked.lexer(text, { gfm: true }), [text]);
  // A blank pane looked like a preview that failed (#653).
  if (text.trim() === '') {
    return (
      <div className="markdown-view">
        <p className="muted">This file is empty.</p>
      </div>
    );
  }
  return <div className="markdown-view">{blocks(tokens, host)}</div>;
}

function blocks(tokens: readonly Token[], host: MarkdownHost): ReactNode[] {
  return tokens.map((t, i) => block(t, host, i));
}

function block(t: Token, host: MarkdownHost, key: number): ReactNode {
  switch (t.type) {
    case 'space':
    case 'def':
      return null;
    case 'heading': {
      const H = `h${Math.min(Math.max((t as Tokens.Heading).depth, 1), 6)}` as 'h1';
      return <H key={key}>{inline((t as Tokens.Heading).tokens, host)}</H>;
    }
    case 'paragraph':
      return <p key={key}>{inline((t as Tokens.Paragraph).tokens, host)}</p>;
    case 'text': {
      const tt = t as Tokens.Text;
      return <p key={key}>{tt.tokens ? inline(tt.tokens, host) : decodeEntities(tt.text)}</p>;
    }
    case 'code': {
      const c = t as Tokens.Code;
      return <CodeBlock key={key} code={c.text} lang={c.lang ?? ''} host={host} />;
    }
    case 'blockquote':
      return <blockquote key={key}>{blocks((t as Tokens.Blockquote).tokens, host)}</blockquote>;
    case 'hr':
      return <hr key={key} />;
    case 'list': {
      const l = t as Tokens.List;
      const items = l.items.map((item, j) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a list's items have no identity of their own
        <li key={j} className={item.task ? 'task' : undefined}>
          {item.tokens.map((it, k) =>
            it.type === 'checkbox' ? (
              <input
                // biome-ignore lint/suspicious/noArrayIndexKey: as above
                key={k}
                type="checkbox"
                checked={(it as Tokens.Checkbox).checked}
                disabled
                aria-label={(it as Tokens.Checkbox).checked ? 'Done' : 'Not done'}
              />
            ) : it.type === 'text' && !l.loose ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: as above
              <span key={k}>
                {(it as Tokens.Text).tokens
                  ? inline((it as Tokens.Text).tokens ?? [], host)
                  : decodeEntities((it as Tokens.Text).text)}
              </span>
            ) : (
              block(it, host, k)
            ),
          )}
        </li>
      ));
      return l.ordered ? (
        <ol key={key} start={typeof l.start === 'number' ? l.start : undefined}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case 'table': {
      const tb = t as Tokens.Table;
      const align = (a: Tokens.TableCell['align']) => (a ? { textAlign: a } : undefined);
      return (
        <table key={key}>
          <thead>
            <tr>
              {tb.header.map((c, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: columns have no identity of their own
                <th key={j} style={align(c.align)}>
                  {inline(c.tokens, host)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tb.rows.map((row, r) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
              <tr key={r}>
                {row.map((c, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: as above
                  <td key={j} style={align(c.align)}>
                    {inline(c.tokens, host)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    case 'html':
      // HTML in the file is shown as the text it is, never run or drawn.
      return (
        <pre key={key} className="markdown-html">
          {(t as Tokens.HTML).text}
        </pre>
      );
    default:
      return 'tokens' in t && Array.isArray(t.tokens) ? (
        <p key={key}>{inline(t.tokens, host)}</p>
      ) : (
        <p key={key}>{decodeEntities(t.raw)}</p>
      );
  }
}

function inline(tokens: readonly Token[], host: MarkdownHost): ReactNode[] {
  return tokens.map((t, i) => inlineOne(t, host, i));
}

function inlineOne(t: Token, host: MarkdownHost, key: number): ReactNode {
  switch (t.type) {
    case 'text':
    case 'escape': {
      const tt = t as Tokens.Text;
      return tt.tokens ? <span key={key}>{inline(tt.tokens, host)}</span> : decodeEntities(tt.text);
    }
    case 'strong':
      return <strong key={key}>{inline((t as Tokens.Strong).tokens, host)}</strong>;
    case 'em':
      return <em key={key}>{inline((t as Tokens.Em).tokens, host)}</em>;
    case 'del':
      return <del key={key}>{inline((t as Tokens.Del).tokens, host)}</del>;
    case 'codespan':
      return <code key={key}>{decodeEntities((t as Tokens.Codespan).text)}</code>;
    case 'br':
      return <br key={key} />;
    case 'link':
      return <Link key={key} token={t as Tokens.Link} host={host} />;
    case 'image':
      return <Picture key={key} token={t as Tokens.Image} host={host} />;
    case 'html':
      return (
        <code key={key} className="markdown-html">
          {(t as Tokens.Tag).text}
        </code>
      );
    default:
      return decodeEntities(t.raw);
  }
}

function Link({ token, host }: { token: Tokens.Link; host: MarkdownHost }) {
  const to = resolveLink(host.path, token.href);
  const label = inline(token.tokens, host);
  if (to.kind === 'off') {
    return (
      <span className="markdown-link off" title={`${to.url} (not opened from the preview)`}>
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="markdown-link"
      title={to.kind === 'file' ? `Open ${to.path}` : `Open ${to.url} in your browser`}
      onClick={() => (to.kind === 'file' ? host.openFile(to.path) : window.fd.openExternal(to.url))}
    >
      {label}
    </button>
  );
}

/** A picture in the file: one of the flight's own, read through the Files view; never the web's. */
function Picture({ token, host }: { token: Tokens.Image; host: MarkdownHost }) {
  const to = resolveLink(host.path, token.href);
  const local = to.kind === 'file' && imageType(to.path) !== null ? to.path : null;
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!local) return;
    let made: string | null = null;
    let live = true;
    host.readImage(local).then(
      (blob) => {
        if (!live) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [local, host]);
  if (url) return <img className="markdown-image" src={url} alt={token.text} />;
  return (
    <span className="markdown-image-off" title={token.href}>
      {`[picture${token.text ? `: ${token.text}` : ''}, ${
        local ? (failed ? 'could not be read' : 'loading') : `not loaded from ${token.href}`
      }]`}
    </span>
  );
}

function CodeBlock({ code, lang, host }: { code: string; lang: string; host: MarkdownHost }) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    setHtml(null);
    if (!host.colorize || !lang) return;
    let live = true;
    host.colorize(code, lang).then(
      (h) => live && setHtml(h),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [code, lang, host]);
  return (
    <pre className="markdown-code">
      {html !== null ? (
        // The editor's colorizer builds this from the code as text, escaped: nothing of the file's
        // runs or is drawn as HTML.
        // biome-ignore lint/security/noDangerouslySetInnerHtml: Monaco's colorize output, see above
        <code dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <code>{code}</code>
      )}
    </pre>
  );
}
