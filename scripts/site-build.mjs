// Builds the website into _site: site/ as it is, images/ and brand/ from docs/, and the parts that
// come from elsewhere in the repo, so no text is kept twice:
//
//   What's new           the newest sections of CHANGELOG.md (never Unreleased)
//   the version          apps/desktop/package.json
//   guide/               docs/GUIDE.md, a page for each of its "## " headings, in site/guide.html
//   sitemap.xml          every page made here
//
// pnpm site previews the result, and .github/workflows/pages.yml deploys it.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The Markdown parser the app's own preview uses.
const ui = createRequire(path.join(root, 'apps', 'ui', 'package.json'));
const { marked } = await import(pathToFileURL(ui.resolve('marked')).href);

const REPO = 'https://github.com/TMHSDigital/FlightDirector';
const LIVE = 'https://tmhsdigital.github.io/FlightDirector/';
export const OUT = path.join(root, '_site');

const read = (...file) => readFileSync(path.join(root, ...file), 'utf8').replaceAll('\r\n', '\n');
const plain = (html) => html.replace(/<[^>]+>|&[a-z#0-9]+;/g, '');
const attribute = (text) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
export const slug = (text) =>
  plain(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** The released versions in a changelog, newest first, each with its bold leads and their text. */
export function releases(changelog) {
  return changelog.split(/\n(?=## )/).flatMap((section) => {
    const m = /^## (\d+\.\d+\.\d+) \((\d{4}-\d\d-\d\d)\)/.exec(section);
    if (!m) return [];
    const date = new Date(`${m[2]}T00:00:00Z`).toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
    const items = section.split(/\n(?=- |#)/).flatMap((item) => {
      const inline = (md) => marked.parseInline(md.replace(/\s*\(#\d[^)]*\)/g, '').trim());
      const [, lead, text] = /^- \*\*(.+?)\*\*\s*([\s\S]*)/.exec(item) ?? [];
      // A small fix is one line with no lead of its own.
      if (!lead) return item.startsWith('- ') ? [{ lead: '', text: inline(item.slice(2)) }] : [];
      return [{ lead: inline(lead.replace(/\.$/, '')), text: inline(text) }];
    });
    return [{ version: m[1], date, items }];
  });
}

/** What a release brought: its named changes, or its small fixes as a list when it has none. */
export function news({ items }) {
  const named = items.filter((i) => i.lead);
  if (named.length) {
    const entry = (i) => `<li><h3>${i.lead}</h3><p>${i.text}</p></li>`;
    return `<ul class="facts">${named.map(entry).join('\n')}</ul>`;
  }
  return items.length
    ? `<ul class="fixes">${items.map((i) => `<li>${i.text}</li>`).join('\n')}</ul>`
    : '<p>Small fixes only.</p>';
}

// The guide's pictures, as the site has them: a smaller file and its size.
const PICTURES = {
  'phone.png': ['phone', 780, 1688],
  'settings-phone.png': ['settings-phone', 1384, 842],
};

/** The guide's HTML with links and pictures that work from guide/ on the site. */
function fromGuide(html) {
  return html
    .replace(/<img[^>]*>/g, (img) => {
      const file = /src="images\/([^"]+)"/.exec(img)?.[1];
      const alt = /alt="([^"]*)"/.exec(img)?.[1] ?? '';
      const [name, width, height] = PICTURES[file] ?? [];
      if (!name) return `<img src="../images/${file}" alt="${alt}" loading="lazy">`;
      return `<picture><source type="image/avif" srcset="../img/${name}.avif"><img src="../img/${name}.webp" width="${width}" height="${height}" alt="${alt}" loading="lazy"></picture>`;
    })
    .replace(/href="(\.\.\/)?([\w-]+\.md)/g, (_, up, file) => {
      return `href="${REPO}/blob/main/${up ? '' : 'docs/'}${file}`;
    });
}

/** A table of the guide: pictures side by side, or keys and controls as entries to link to. */
function table({ header, rows }) {
  const inline = (cell) => marked.parseInline(cell.text);
  const all = [header, ...rows];
  if (all.some((r) => /images\//.test(r[0].text))) {
    const [pictures, captions] = all.filter((r) => r[0].text);
    const figure = (cell, i) =>
      `<figure>${inline(cell)}<figcaption>${captions ? inline(captions[i]) : ''}</figcaption></figure>`;
    return `<div class="shots">${pictures.map(figure).join('')}</div>`;
  }
  const entries = rows.map(([term, text]) => ({
    id: slug(inline(term)),
    term: inline(term),
    text: inline(text),
    key: /^(Ctrl|Shift|F\d)/.test(plain(inline(term))),
  }));
  const first = (html) => plain(html.split(/(?<=[.:]) (?=[A-Z<])/)[0]).replace(/[:.]$/, '');
  const keys = entries.filter((e) => e.key);
  return `<h2 id="keys">Keys</h2>
<dl class="keys">${keys.map((e) => `<div><dt>${e.term}</dt><dd><a href="#${e.id}">${first(e.text)}</a></dd></div>`).join('\n')}</dl>
<h2 id="all">Every key and action</h2>
${entries.map((e) => `<section class="entry" id="${e.id}"><h3>${e.term}</h3><p>${e.text}</p></section>`).join('\n')}`;
}

/** The guide as pages: its introduction, then one for each "## " heading. */
export function guidePages(markdown) {
  const [top, ...sections] = markdown.split(/\n(?=## )/);
  const pages = sections.map((section) => {
    const [heading, ...body] = section.split('\n');
    const title = heading.slice(3).trim();
    const html = marked
      .lexer(body.join('\n'))
      .map((token) => (token.type === 'table' ? table(token) : marked.parser([token])))
      .join('');
    return { title, file: `${slug(title)}.html`, html: fromGuide(html) };
  });
  const intro = fromGuide(marked.parse(top.split('\n').slice(1).join('\n')));
  const list = pages.map((p) => `<li><a href="${p.file}">${p.title}</a></li>`).join('\n');
  return [
    { title: 'Guide', file: 'index.html', html: `${intro}<ul class="contents">${list}</ul>` },
    ...pages,
  ];
}

const nav = (label, links) =>
  `<div role="group" aria-label="${label}"><p aria-hidden="true">${label}</p>${links
    .map(([href, text, now]) => `<a href="${href}"${now ? ' aria-current="page"' : ''}>${text}</a>`)
    .join('\n')}</div>`;

/** The home page's side list: a link per section, in the page's own order, under a few names. */
export const HOME_LIST = [
  nav('See it', [
    ['#demo', 'The board'],
    ['#assistant', 'The Assistant'],
    ['#missions', 'Missions'],
    ['#trailer', 'Trailer'],
    ['#flights', 'Flights'],
    ['#phone', 'Phone'],
  ]),
  nav('Get it', [
    ['#new', "What's new"],
    ['#security', 'Security'],
    ['#install', 'Install'],
  ]),
  nav('Learn more', [
    ['guide/', 'Guide'],
    [REPO, 'GitHub'],
  ]),
].join('\n');

/** The side list of any other page: Home first, then the guide, then where to go from here. */
const otherList = (home, guide) =>
  [
    `<a class="home" href="${home}">Home</a>`,
    nav('Guide', guide),
    nav('Get it', [
      [`${home}#new`, "What's new"],
      [`${home}#install`, 'Install'],
      [REPO, 'GitHub'],
    ]),
  ].join('\n');

function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (values[name] === undefined) throw new Error(`The site has no value for {{${name}}}.`);
    return values[name];
  });
}

/** Writes the whole site into `out`, replacing what is there. Returns the pages' addresses. */
export function build(out = OUT) {
  rmSync(out, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(out, { recursive: true });
  cpSync(path.join(root, 'site'), out, { recursive: true });
  cpSync(path.join(root, 'docs', 'images'), path.join(out, 'images'), { recursive: true });
  cpSync(path.join(root, 'docs', 'brand'), path.join(out, 'brand'), { recursive: true });
  for (const part of ['guide', 'rail', 'footer']) rmSync(path.join(out, `${part}.html`));

  // A page and its styles change together: the address of each holds a hash of what is in it.
  const hashed = (html) =>
    html.replace(
      /(?<==")([./]*(?:FlightDirector\/)?)((?:style|demo|rail)\.(?:css|js))"/g,
      (_, up, file) => {
        const hash = createHash('sha256').update(read('site', file)).digest('hex').slice(0, 8);
        return `${up}${file}?v=${hash}"`;
      },
    );
  const write = (file, html) => {
    mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
    writeFileSync(path.join(out, file), hashed(html));
  };

  const { version } = JSON.parse(read('apps', 'desktop', 'package.json'));
  const [latest, ...older] = releases(read('CHANGELOG.md'));
  // The frame every page shares. The demo's count and its waiting card are on the home page only.
  const frame = (home, list, demo = {}) => ({
    rail: fill(read('site', 'rail.html'), { home, list, version, badge: '', cards: '', ...demo }),
    footer: fill(read('site', 'footer.html'), { home }),
  });
  write(
    'index.html',
    fill(read('site', 'index.html'), {
      version: latest.version,
      date: latest.date,
      ...frame('./', HOME_LIST, {
        badge:
          '<a class="badge needs-js" href="#demo-board">Demo: <span data-fd="count">Nothing needs you</span></a>',
        cards:
          '<div class="rail-cards needs-js"><p class="demo-from"><b class="demo-tag">Demo</b> From the board</p><div data-fd="cards" data-stays class="fd-ui"></div></div>',
      }),
      news: news(latest),
      older: older
        .slice(0, 2)
        .map((r) => {
          const leads = r.items.filter((i) => i.lead).map((i) => i.lead);
          const text = leads.length ? `${leads.slice(0, 4).join('. ')}.` : 'Fixes.';
          return `<li><strong>${r.version}</strong> ${text}</li>`;
        })
        .join('\n'),
    }),
  );
  const pages = guidePages(read('docs', 'GUIDE.md'));
  const guideList = (at, page) =>
    pages.map((p, i) =>
      i ? [at + p.file, p.title, p === page] : [at || './', 'Overview', p === page],
    );
  const root404 = '/FlightDirector/';
  write(
    '404.html',
    fill(
      read('site', '404.html'),
      frame(root404, otherList(root404, guideList(`${root404}guide/`))),
    ),
  );
  const link = (page) => (page.file === 'index.html' ? './' : page.file);
  pages.forEach((page, i) => {
    const step = (p, label) =>
      p ? `<a href="${link(p)}"><small>${label}</small>${p.title}</a>` : '<span></span>';
    const pager = `<nav class="pager" aria-label="Next and previous">${step(pages[i - 1], 'Previous')}${step(pages[i + 1], 'Next')}</nav>`;
    const about = i === 0 ? 'How to use FlightDirector' : `${page.title}, in FlightDirector`;
    write(
      `guide/${page.file}`,
      fill(read('site', 'guide.html'), {
        title: attribute(
          i === 0 ? 'The FlightDirector guide' : `${page.title}: the FlightDirector guide`,
        ),
        description: attribute(`${about}: the board for Claude Code sessions on Windows.`),
        url: `${LIVE}guide/${i === 0 ? '' : page.file}`,
        heading: i === 0 ? 'The guide' : page.title,
        body: page.html + pager,
        ...frame('../', otherList('../', guideList('', page))),
      }),
    );
  });

  const urls = [LIVE, ...pages.map((p, i) => `${LIVE}guide/${i === 0 ? '' : p.file}`)];
  writeFileSync(
    path.join(out, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}\n</urlset>\n`,
  );
  return urls;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const urls = build();
  console.log(`Built the site into ${OUT}: ${urls.length} pages.`);
}
