import { describe, expect, it } from 'vitest';
import { decodeEntities, resolveLink } from './markdownLinks';

describe('resolveLink (#644)', () => {
  it("takes a relative path from the file's folder, and a leading slash from the root", () => {
    expect(resolveLink('docs/GUIDE.md', 'SPEC.md')).toEqual({ kind: 'file', path: 'docs/SPEC.md' });
    expect(resolveLink('docs/GUIDE.md', '../README.md#top')).toEqual({
      kind: 'file',
      path: 'README.md',
    });
    expect(resolveLink('docs/GUIDE.md', './images/a%20b.png')).toEqual({
      kind: 'file',
      path: 'docs/images/a b.png',
    });
    expect(resolveLink('docs/GUIDE.md', '/LICENSE.md')).toEqual({
      kind: 'file',
      path: 'LICENSE.md',
    });
  });

  it('opens GitHub pages, and follows nothing else', () => {
    expect(resolveLink('a.md', 'https://github.com/o/r/issues/1')).toEqual({
      kind: 'github',
      url: 'https://github.com/o/r/issues/1',
    });
    for (const href of [
      'https://example.com',
      'https://github.com.evil.example/x',
      'http://github.com/x',
      'javascript:alert(1)',
      'mailto:a@b.c',
      'C:/Windows/x.md',
      '//server/share/x.md',
      '#section',
      '../../out.md',
      '%E0%A4%A',
    ]) {
      expect(resolveLink('docs/a.md', href).kind, href).toBe('off');
    }
  });
});

describe('decodeEntities', () => {
  it('turns named and numbered references into characters, and leaves unknown ones', () => {
    expect(decodeEntities('a &amp; b &lt;c&gt; &#39;d&#x27; &nbsp;&bogus;')).toBe(
      "a & b <c> 'd' \u00a0&bogus;",
    );
  });
});
