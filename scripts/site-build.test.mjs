import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SETTINGS_INDEX, SETTINGS_SECTIONS } from '../apps/ui/src/settingsSearch.ts';
import { DEFAULT_HOTKEYS } from '../packages/shared/src/hotkeys.ts';
import { build, guidePages, news, release, releases, searchIndex } from './site-build.mjs';

describe('releases', () => {
  it('reads released versions newest first, without Unreleased or issue numbers', () => {
    const list = releases(
      '# Changelog\n\n## Unreleased\n\n- **Not yet.** Soon.\n\n## 2.1.0 (2026-03-04)\n\n### Added\n\n- **A `new` thing.** It works (#12, #13).\n  More.\n- No lead.\n- **Clone...** is a button.\n\n## 2.0.0 (2026-01-02)\n\n- **Old.** Text.\n',
    );
    expect(list.map((r) => [r.version, r.date])).toEqual([
      ['2.1.0', 'March 4, 2026'],
      ['2.0.0', 'January 2, 2026'],
    ]);
    expect(list[0].items).toEqual([
      { lead: 'A <code>new</code> thing', text: 'It works.\n  More.' },
      { lead: '', text: 'No lead.' },
      { lead: '', text: '<strong>Clone...</strong> is a button.' },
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

describe('release', () => {
  const at = { version: '1.2.0', date: 'May 1, 2026' };
  it('has a link to its version, and looks right with nothing to list', () => {
    const empty = release({ ...at, items: [] });
    expect(empty).toContain('<h2 id="1.2.0">1.2.0 <a class="to" href="#1.2.0"');
    expect(empty).toContain('Small fixes only.');
    const html = release({
      ...at,
      items: [
        { lead: 'New', text: 'It works.' },
        { lead: '', text: 'A fix.' },
      ],
    });
    expect(html).toContain('<details><summary>New</summary><p>It works.</p></details>');
    expect(html).toContain('<li>A fix.</li>');
    expect(html).not.toContain('Small fixes only.');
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

  it('gives headings and settings an address, and links between pages', () => {
    const [, one] = guidePages(
      "# Guide\n\n## One\n\nSee [two](#two) and [below](#more).\n\n### More\n\n- **More.** Text.\n- Plain.\n\n## Two\n\n| Key | What |\n| --- | --- |\n| `F1` | The tile's guide. |\n",
    );
    expect(one.html).toContain('href="two.html"');
    expect(one.html).toContain('href="#more"');
    expect(one.html).toContain(
      '<h2 id="more">More <a class="to" href="#more" aria-label="Link to More">',
    );
    expect(one.html).toContain('<li id="more-2"><strong>More.</strong>');
  });

  it('keeps apostrophes, which the parser writes as entities', () => {
    const pages = guidePages(
      "# Guide\n\n## Keys\n\n| Key | What |\n| --- | --- |\n| `F1` | Open the tile's guide. More. |\n",
    );
    expect(pages[1].html).toContain('<a href="#f1">Open the tile&#39;s guide</a>');
    const entry = searchIndex(pages).find((e) => e.url === 'keys.html#f1');
    expect(entry).toEqual({
      title: 'F1',
      in: 'Keys',
      url: 'keys.html#f1',
      text: "Open the tile's guide. More.",
    });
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

  it('finds every setting, settings page, and hotkey of the app in the guide', () => {
    const index = JSON.parse(readFileSync(path.join(out, 'guide', 'search.json'), 'utf8'));
    const text = (of) => of.map((e) => `${e.title} ${e.text}`.toLowerCase()).join('\n');
    const settings = text(index.filter((e) => e.url.startsWith('settings.html')));
    // Controls of a setting that is there, and the app's spelling of License.
    const within = [
      'Show',
      'Level',
      'Licence',
      'Changelog',
      'Keep a record of what each flight ran and edited',
      'Support the project',
    ];
    const lost = [...SETTINGS_SECTIONS, ...SETTINGS_INDEX]
      .map((s) => s.label)
      .filter((label) => !within.includes(label) && !settings.includes(label.toLowerCase()));
    expect(lost).toEqual([]);
    const keys = text(index.filter((e) => e.url.startsWith('hotkeys-and-controls.html')));
    const missing = Object.values(DEFAULT_HOTKEYS).filter((k) => !keys.includes(k.toLowerCase()));
    expect(missing).toEqual([]);
    // Each result leads to a place that is there.
    for (const { url } of index) {
      const [file, id] = url.split('#');
      const html = readFileSync(path.join(out, 'guide', file), 'utf8');
      if (id) expect(html.split(`id="${id}"`), url).toHaveLength(2);
    }
  });

  it('has every release on What is new, each with its own link', () => {
    const html = readFileSync(path.join(out, 'whats-new.html'), 'utf8');
    const changelog = readFileSync(path.join(import.meta.dirname, '..', 'CHANGELOG.md'), 'utf8');
    const versions = [...changelog.matchAll(/^## (\d+\.\d+\.\d+) /gm)].map((m) => m[1]);
    expect([...html.matchAll(/<h2 id="([^"]+)"/g)].map((m) => m[1])).toEqual(versions);
  });

  it('keeps the anchors older links use, and lists every page in the sitemap', () => {
    const home = readFileSync(path.join(out, 'index.html'), 'utf8');
    for (const id of ['content', 'missions', 'flights', 'assistant', 'security', 'install']) {
      expect(home).toContain(`id="${id}"`);
    }
    const old = {
      'status-dots-and-permission-cards': [],
      'remote-control-the-assistant-from-claude-duet': [],
      'device-access': [],
      'connected-apps': [],
      'hotkeys-and-controls': ['keys', 'all', 'ctrl-alt-k', 'ctrl-alt-f', 'window-x'],
    };
    for (const [page, ids] of Object.entries(old)) {
      const html = readFileSync(path.join(out, 'guide', `${page}.html`), 'utf8');
      for (const id of ids) expect(html).toContain(`id="${id}"`);
    }
    const listed = readFileSync(path.join(out, 'sitemap.xml'), 'utf8').match(/<loc>/g);
    expect(listed).toHaveLength(pages().filter((p) => p !== '404.html').length);
  });
});
