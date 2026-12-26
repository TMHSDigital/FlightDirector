// Builds the website into _site: site/ as it is, images/ and brand/ from docs/, and the parts that
// come from elsewhere in the repo, so no text is kept twice:
//
//   What's new           CHANGELOG.md (never Unreleased): the newest release on the home page, and
//                        every one in whats-new.html
//   the version          apps/desktop/package.json
//   guide/               docs/GUIDE.md, a page for each of its "## " headings, in site/guide.html
//   guide/search.json    every heading, key, and setting of those pages, for the guide's search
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
/** The text of some HTML, as a reader sees it. */
const words = (html) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&(lt|gt|quot|#39|amp);/g, (_, name) => ENTITIES[name])
    .replace(/\s+/g, ' ')
    .trim();
const ENTITIES = { lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' };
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
      const inline = (md) =>
        marked
          .parseInline(md.replace(/\s*\(#\d[^)]*\)/g, '').trim())
          .replace(/href="(?![a-z]+:)/g, `href="${REPO}/blob/main/`);
      // A lead is a sentence of its own. Bold words that begin one, such as a button's, are not.
      const [, lead, text] = /^- \*\*(.+?[^.][.!?])\*\*\s*([\s\S]*)/.exec(item) ?? [];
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

/** One release on the What's new page: its named changes, each opening to its text, then the rest. */
export function release({ version, date, items }, open = false) {
  const named = items.filter((i) => i.lead);
  const small = items.filter((i) => !i.lead);
  const entry = (i) =>
    i.text
      ? `<details${open ? ' open' : ''}><summary>${i.lead}</summary><p>${i.text}</p></details>`
      : `<p class="only">${i.lead}</p>`;
  const list = small.length || !named.length ? news({ items: small }) : '';
  const many = `${small.length} ${named.length ? 'smaller ' : ''}changes`;
  const rest = small.length > 4 ? `<details><summary>${many}</summary>${list}</details>` : list;
  return `<section class="release">
${heading(2, version, version)}
<p class="when">${date}</p>
${named.map(entry).join('\n')}
${rest}
</section>`;
}

// The guide's pictures, as the site has them: a smaller file and its size.
const PICTURES = {
  'phone.png': ['phone', 780, 1688],
  'settings-phone.png': ['settings-phone', 1384, 842],
  'save-launch.png': ['save-launch', 1384, 841],
  'mission-plan.png': ['mission-plan', 1384, 841],
  'mission-view.png': ['mission-view', 1384, 841],
  'assistant-asks.png': ['assistant-asks', 1384, 841],
  'settings-assistant.png': ['settings-assistant', 1384, 841],
};

/** A heading with a link to it, which site.js copies on a click. */
const heading = (level, id, html) => `<h${level} id="${id}">${html}${linkTo(id, html)}</h${level}>`;
const linkTo = (id, html) =>
  ` <a class="to" href="#${id}" aria-label="Link to ${attribute(words(html))}">#</a>`;

/** The guide's HTML with links and pictures that work from guide/ on the site. */
function fromGuide(html, titles) {
  return (
    html
      // A link to another "## " heading goes to that heading's page.
      .replace(/href="#([\w-]+)"/g, (link, id) => (titles.has(id) ? `href="${id}.html"` : link))
      // A picture on a line of its own, with its title as the caption.
      .replace(/<p>(<img[^>]* title="([^"]*)"[^>]*>)<\/p>/g, (_, img, caption) => {
        return `<figure class="real">${img}<figcaption>${caption}</figcaption></figure>`;
      })
      .replace(/<img[^>]*>/g, (img) => {
        const file = /src="images\/([^"]+)"/.exec(img)?.[1];
        const alt = /alt="([^"]*)"/.exec(img)?.[1] ?? '';
        const [name, width, height] = PICTURES[file] ?? [];
        if (!name) return `<img src="../images/${file}" alt="${alt}" loading="lazy">`;
        return `<a class="zoom" href="../img/${name}.webp"><picture><source type="image/avif" srcset="../img/${name}.avif"><img src="../img/${name}.webp" width="${width}" height="${height}" alt="${alt}" loading="lazy"></picture></a>`;
      })
      .replace(/href="(\.\.\/)?([\w-]+\.md)/g, (_, up, file) => {
        return `href="${REPO}/blob/main/${up ? '' : 'docs/'}${file}`;
      })
  );
}

/** A table of the guide: pictures side by side, or things to say or press as entries to link to. */
function table({ header, rows }) {
  const inline = (cell) => marked.parseInline(cell.text);
  const all = [header, ...rows];
  if (all.some((r) => /images\//.test(r[0].text))) {
    const [pictures, captions] = all.filter((r) => r[0].text);
    const figure = (cell, i) =>
      `<figure class="real">${inline(cell)}<figcaption>${captions ? inline(captions[i]) : ''}</figcaption></figure>`;
    return `<div class="shots">${pictures.map(figure).join('')}</div>`;
  }
  const entries = rows.map(([term, text]) => ({
    id: slug(inline(term)),
    term: inline(term),
    text: inline(text),
    key: /^(Ctrl|Shift|F\d)/.test(plain(inline(term))),
  }));
  const entry = (e) =>
    `<section class="entry" id="${e.id}"><h3>${e.term}${linkTo(e.id, e.term)}</h3><p>${e.text}</p></section>`;
  const first = (html) =>
    html
      .split(/(?<=[.:]) (?=[A-Z<])/)[0]
      .replace(/<[^>]+>/g, '')
      .replace(/[:.]$/, '');
  const keys = entries.filter((e) => e.key);
  if (!keys.length) return entries.map(entry).join('\n');
  return `${heading(2, 'keys', 'Keys')}
<dl class="keys">${keys.map((e) => `<div><dt>${e.term}</dt><dd><a href="#${e.id}">${first(e.text)}</a></dd></div>`).join('\n')}</dl>
${heading(2, 'all', 'Every key and action')}
${entries.map(entry).join('\n')}`;
}

/** What "On this page" lists: each heading, or each entry of a page of keys. */
function onThisPage(html) {
  const found = [
    ...html.matchAll(
      /<h2 id="([^"]+)">(.*?) <a class="to"|<section class="entry" id="([^"]+)"><h3>(.*?) <a class="to"/g,
    ),
  ].map(([, id, text, entry, term]) => ({ id: id ?? entry, text: text ?? term, under: !id }));
  if (found.length < 3) return '';
  const item = (h) =>
    `<li${h.under ? ' class="under"' : ''}><a href="#${h.id}">${h.text.replace(/<[^>]+>/g, '')}</a></li>`;
  return here(found.map(item).join('\n'));
}

/** The list beside a long page. Folded on a narrow screen, where it is above the text. */
const here = (items) =>
  `<nav class="here" aria-label="On this page"><details open><summary>On this page</summary><ul>
${items}
</ul></details></nav><script>if(matchMedia('(max-width: 1240px)').matches)document.querySelector('.here details').open=false</script>`;

/**
 * What the guide's search looks through: each page, heading, key, and setting (a list item that
 * begins with its name in bold), with the text that belongs to it and the address it is at.
 */
export function searchIndex(pages) {
  return pages.flatMap((page) => {
    const parts = page.html.split(
      /(?=<h2 id=|<section class="entry"|<li id=)|(?<=<\/li>)(?=\s*<\/ul>)/,
    );
    let under = '';
    return parts.flatMap((part, i) => {
      const id = /^<(?:h2|section|li)[^>]* id="([^"]+)"/.exec(part)?.[1];
      const clean = part.replace(/ <a class="to".*?<\/a>/g, '');
      const name =
        /^(?:<h2[^>]*>(.*?)<\/h2>|<section[^>]*><h3>(.*?)<\/h3>|<li[^>]*>(?:<p>)?<strong>(.*?)<\/strong>)/s;
      const found = name.exec(clean);
      const title = found ? words(found[1] ?? found[2] ?? found[3]).replace(/[.:]$/, '') : '';
      const text = words(
        clean.slice(found?.[0].length ?? 0).replace(/<\/(p|li|h3|figcaption)>/g, ' '),
      );
      const about = text.replace(/^[:,.] /, '');
      if (i === 0) return [{ title: page.title, in: '', url: page.file, text }];
      if (!id) return [];
      if (part.startsWith('<h2')) under = title;
      const at = part.startsWith('<li') && under ? `${page.title}, ${under}` : page.title;
      return [{ title, in: at, url: `${page.file}#${id}`, text: about }];
    });
  });
}

/** The guide as pages: its introduction, then one for each "## " heading. */
export function guidePages(markdown) {
  const [top, ...sections] = markdown.split(/\n(?=## )/);
  const titleOf = (section) => section.split('\n')[0].slice(3).trim();
  const titles = new Set(sections.map((s) => slug(titleOf(s))));
  const pages = sections.map((section) => {
    const title = titleOf(section);
    const used = new Set();
    // An address of its own for each heading and setting on the page.
    const address = (html) => {
      const base = slug(html);
      let id = base;
      for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
      used.add(id);
      return id;
    };
    const html = marked
      .lexer(section.split('\n').slice(1).join('\n'))
      .map((token) => {
        if (token.type === 'table') return table(token);
        if (token.type !== 'heading') return marked.parser([token]);
        const text = marked.parseInline(token.text);
        return heading(token.depth - 1, address(text), text);
      })
      .join('')
      .replace(/<li>(<p>)?<strong>(.*?)<\/strong>/g, (_, p = '', name) => {
        return `<li id="${address(name)}">${p}<strong>${name}</strong>`;
      });
    return { title, file: `${slug(title)}.html`, html: fromGuide(html, titles) };
  });
  const intro = fromGuide(marked.parse(top.split('\n').slice(1).join('\n')), titles);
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
const otherList = (home, guide, onNews = false) =>
  [
    `<a class="home" href="${home}">Home</a>`,
    nav('Guide', guide),
    nav('Get it', [
      [`${home}whats-new.html`, "What's new", onNews],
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

  // Every page needs both stylesheets, so they are one file, and one request.
  writeFileSync(path.join(out, 'style.css'), read('site', 'demo.css') + read('site', 'style.css'));
  rmSync(path.join(out, 'demo.css'));
  const pages = guidePages(read('docs', 'GUIDE.md'));
  mkdirSync(path.join(out, 'guide'));
  writeFileSync(path.join(out, 'guide', 'search.json'), JSON.stringify(searchIndex(pages)));

  // A page and its styles change together: the address of each holds a hash of what is in it.
  const hashed = (html) =>
    html.replace(
      /(?<==")([./]*(?:FlightDirector\/)?)((?:style|demo|site|search)\.(?:css|js|json))"/g,
      (_, up, file) => {
        const from = path.join(out, file === 'search.json' ? 'guide' : '', file);
        const hash = createHash('sha256').update(readFileSync(from)).digest('hex').slice(0, 8);
        return `${up}${file}?v=${hash}"`;
      },
    );
  const write = (file, html) => {
    mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
    writeFileSync(path.join(out, file), hashed(html));
  };

  const { version } = JSON.parse(read('apps', 'desktop', 'package.json'));
  const all = releases(read('CHANGELOG.md'));
  const [latest, ...older] = all;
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
  write(
    'whats-new.html',
    fill(read('site', 'whats-new.html'), {
      here: here(
        all
          .map((r) => `<li><a href="#${r.version}">${r.version} <small>${r.date}</small></a></li>`)
          .join('\n'),
      ),
      releases: all.map((r, i) => release(r, i === 0)).join('\n'),
      ...frame('./', otherList('./', guideList('guide/'), true)),
    }),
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
        here: onThisPage(page.html),
        body: page.html + pager,
        ...frame('../', otherList('../', guideList('', page))),
      }),
    );
  });

  const urls = [
    LIVE,
    `${LIVE}whats-new.html`,
    ...pages.map((p, i) => `${LIVE}guide/${i === 0 ? '' : p.file}`),
  ];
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
