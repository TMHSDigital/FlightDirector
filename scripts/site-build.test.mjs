import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build, guidePages, news, releases } from './site-build.mjs';

describe('releases', () => {
  it('reads released versions newest first, without Unreleased or issue numbers', () => {
    const list = releases(
      '# Changelog\n\n## Unreleased\n\n- **Not yet.** Soon.\n\n## 2.1.0 (2026-03-04)\n\n### Added\n\n- **A `new` thing.** It works (#12, #13).\n  More.\n- No lead.\n\n## 2.0.0 (2026-01-02)\n\n- **Old.** Text.\n',
    );
    expect(list.map((r) => [r.version, r.date])).toEqual([
      ['2.1.0', 'March 4, 2026'],
      ['2.0.0', 'January 2, 2026'],
    ]);
    expect(list[0].items).toEqual([
      { lead: 'A <code>new</code> thing', text: 'It works.\n  More.' },
      { lead: '', text: 'No lead.' },
    ]);
  });
});

describe('news', () => {
  const lead = { lead: 'New', text: 'It works.' };
  const small = { lead: '', text: 'A fix.' };
  it('names what changed, and never leaves a release empty', () => {
    expect(news({ items: [lead, small] })).toContain('<h3>New</h3><p>It works.</p>');
    expect(news({ items: [lead, small] })).not.toContain('A fix.');
    expect(news({ items: [small] })).toContain('<li>A fix.</li>');
    expect(news({ items: [] })).toContain('Small fixes only.');
  });
});

describe('guidePages', () => {
  it('makes an index and a page for each heading, with links that work from the site', () => {
    const pages = guidePages(
      '# Guide\n\nHello.\n\n## One: a & b\n\nSee [support](../SUPPORT.md) and [model](SECURITY-MODEL.md).\n\n## Two\n\n| Key | What |\n| --- | --- |\n| `Ctrl+K` | Go. More. |\n',
    );
    expect(pages.map((p) => p.file)).toEqual(['index.html', 'one-a-b.html', 'two.html']);
    expect(pages[1].html).toContain('/blob/main/SUPPORT.md"');
    expect(pages[1].html).toContain('/blob/main/docs/SECURITY-MODEL.md"');
    expect(pages[2].html).toContain('<a href="#ctrl-k">Go</a>');
  });
});

describe('the built site', () => {
  let out;
  beforeAll(() => {
    out = mkdtempSync(path.join(os.tmpdir(), 'fd-site-'));
    build(out);
  });
  afterAll(() => rmSync(out, { recursive: true, force: true }));
  const pages = () => readdirSync(out, { recursive: true }).filter((f) => f.endsWith('.html'));

  it('has no link, picture, or anchor of its own that leads nowhere', () => {
    const lost = [];
    for (const page of pages()) {
      const html = readFileSync(path.join(out, page), 'utf8');
      expect(html).not.toContain('{{');
      const refs = [...html.matchAll(/\s(?:href|src|poster|srcset)="([^"]*)"/g)]
        .flatMap(([, value]) => value.split(', '))
        .map((value) => value.split(' ')[0])
        .filter((value) => !/^[a-z]+:/.test(value));
      for (const ref of refs) {
        const url = new URL(ref, `http://site/FlightDirector/${page.replaceAll('\\', '/')}`);
        let file = decodeURIComponent(url.pathname).replace('/FlightDirector/', '');
        if (file === '' || file.endsWith('/')) file += 'index.html';
        const target = path.join(out, file);
        const there =
          existsSync(target) &&
          (!url.hash || readFileSync(target, 'utf8').includes(`id="${url.hash.slice(1)}"`));
        if (!there) lost.push(`${page}: ${ref}`);
      }
    }
    expect(lost).toEqual([]);
  });

  it('has the same frame on every page, and names each home section as the side list does', () => {
    for (const page of pages()) {
      const html = readFileSync(path.join(out, page), 'utf8');
      expect(html).toContain('aria-controls="menu"');
      expect(html).toContain('>GitHub</a>');
      expect(html).toMatch(/#install">Install<\/a>/);
      if (page !== 'index.html') expect(html).toContain('>Home</a>');
    }
    const home = readFileSync(path.join(out, 'index.html'), 'utf8');
    const nav = /<nav aria-label="Site">.*?<\/nav>/s.exec(home)[0];
    const listed = [...nav.matchAll(/href="#([\w-]+)">([^<]+)</g)].map((m) => [m[1], m[2]]);
    const sections = [
      ...home.matchAll(
        /<section class="place[^>]* id="([\w-]+)"[^>]*>\s*<p class="tab"><span>([^<]+)</g,
      ),
    ].map((m) => [m[1], m[2]]);
    expect(sections).toEqual(listed);
  });

  it('keeps the anchors older links use, and lists every page in the sitemap', () => {
    const home = readFileSync(path.join(out, 'index.html'), 'utf8');
    for (const id of ['content', 'missions', 'flights', 'assistant', 'security', 'install']) {
      expect(home).toContain(`id="${id}"`);
    }
    const listed = readFileSync(path.join(out, 'sitemap.xml'), 'utf8').match(/<loc>/g);
    expect(listed).toHaveLength(pages().filter((p) => p !== '404.html').length);
  });
});
