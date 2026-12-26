// What every page shares: the side list, links to headings, bigger pictures, and the guide's search.

// The side list. On a narrow screen it opens from the Menu button. On the home page it marks the
// section you are in, as the app marks the flight you are on.
(() => {
  const menu = document.querySelector('.menu');
  const body = document.getElementById('menu');
  const open = (yes) => menu.setAttribute('aria-expanded', String(yes));
  const isOpen = () => menu.getAttribute('aria-expanded') === 'true';
  menu.addEventListener('click', () => open(!isOpen()));
  body.addEventListener('click', (e) => e.target.closest('a') && open(false));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen()) return;
    open(false);
    menu.focus();
  });
  // A press or focus anywhere else closes it.
  for (const event of ['pointerdown', 'focusin']) {
    document.addEventListener(event, (e) => {
      if (isOpen() && !body.contains(e.target) && !menu.contains(e.target)) open(false);
    });
  }

  // Shows the current entry when the list is longer than the rail, without moving the page.
  const nav = body.querySelector('nav');
  const reveal = (a) => {
    const list = a.closest('nav');
    const [n, r] = [list.getBoundingClientRect(), a.getBoundingClientRect()];
    if (r.top < n.top) list.scrollTop += r.top - n.top - 8;
    else if (r.bottom > n.bottom) list.scrollTop += r.bottom - n.bottom + 8;
  };
  // "On this page" marks where you are too. It is folded where it sits above the text.
  const here = document.querySelector('.here');
  matchMedia('(max-width: 1240px)').addEventListener('change', (e) => {
    if (here) here.querySelector('details').open = !e.matches;
  });
  // The demo's card takes room from the list when it comes: the current entry stays in sight.
  new ResizeObserver(() => {
    const here = nav.querySelector('[aria-current]');
    if (here && nav.offsetParent) reveal(here);
  }).observe(nav);
  const links = [...(here ?? nav).querySelectorAll('a[href^="#"]')];
  if (!links.length) return;

  const places = links.map((a) => document.getElementById(a.hash.slice(1)));
  // Where you went by a link or Back stays marked until you scroll away from it yourself.
  let chosen = null;
  let restedAt = null;
  let timer;

  /** The section at a line a third of the way down, which reaches the bottom as the page ends. */
  function onScreen() {
    const height = innerHeight;
    const left = document.documentElement.scrollHeight - height - scrollY;
    const line = Math.max(height * 0.35, height - left);
    let at = 0;
    places.forEach((place, i) => {
      const { top, height: tall } = place.getBoundingClientRect();
      const before = i && places[i - 1].getBoundingClientRect();
      // Two side by side share their height: the first half of the way is the left one's.
      const beside = before && Math.abs(before.top - top) < 4;
      const from = beside ? top + Math.max(tall, before.height) / 2 : top;
      if (from <= line) at = i;
    });
    return at;
  }
  function mark() {
    const at = chosen ?? onScreen();
    links.forEach((a, i) => {
      if (i !== at) a.removeAttribute('aria-current');
      else if (!a.hasAttribute('aria-current')) {
        a.setAttribute('aria-current', 'true');
        reveal(a);
      }
    });
  }
  function choose(hash) {
    const i = links.findIndex((a) => a.hash === hash);
    chosen = i < 0 ? null : i;
    restedAt = null;
    settle();
    mark();
  }
  function settle() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      restedAt = scrollY;
    }, 200);
  }
  addEventListener(
    'scroll',
    () => {
      if (chosen !== null) {
        if (restedAt === null) settle();
        else if (Math.abs(scrollY - restedAt) > 60) chosen = null;
      }
      mark();
    },
    { passive: true },
  );
  addEventListener('resize', mark);
  addEventListener('hashchange', () => choose(location.hash));
  for (const a of links) a.addEventListener('click', () => choose(a.hash));
  // Measuring the page would hold up its first paint, so it comes just after.
  requestAnimationFrame(() => setTimeout(() => choose(location.hash)));
})();

// A heading's # copies its address. Without a clipboard it is a plain link.
document.addEventListener('click', async (e) => {
  const a = e.target.closest('a.to');
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  try {
    await navigator.clipboard.writeText(a.href);
  } catch {
    return;
  }
  const said = document.createElement('span');
  said.className = 'copied';
  said.setAttribute('role', 'status');
  a.after(said);
  said.textContent = 'Link copied';
  setTimeout(() => said.remove(), 1800);
});

// A picture opens large over the page. Without JavaScript its link opens the file.
(() => {
  let box;
  function show(link) {
    if (!box) {
      box = document.createElement('dialog');
      box.className = 'large';
      box.setAttribute('aria-label', 'Larger picture');
      box.innerHTML = '<button type="button">Close</button><div tabindex="0"><img alt=""></div>';
      // A click anywhere but on the picture closes it, as Esc does.
      box.addEventListener('click', (e) => e.target.localName !== 'img' && box.close());
      document.body.append(box);
    }
    const small = link.querySelector('img');
    const img = box.querySelector('img');
    img.src = link.href;
    img.alt = small.alt;
    // Its size is known before it has loaded, so nothing jumps.
    img.width = small.getAttribute('width');
    img.height = small.getAttribute('height');
    img.classList.toggle('wide', img.width > img.height);
    box.showModal();
    box.querySelector('div').scrollTo(0, 0);
  }
  for (const link of document.querySelectorAll('a.zoom')) {
    link.setAttribute('role', 'button');
    link.setAttribute('aria-label', `Larger picture: ${link.querySelector('img').alt}`);
    link.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      show(link);
    });
    link.addEventListener('keydown', (e) => {
      if (e.key !== ' ') return;
      e.preventDefault();
      show(link);
    });
  }
})();

// The guide's search. Its list of headings, keys, and settings comes from this site, when it is
// first used.
(() => {
  const find = document.querySelector('.find');
  if (!find) return;
  const input = find.querySelector('input');
  const box = find.querySelector('.found');
  const list = box.querySelector('[role="listbox"]');
  const status = box.querySelector('p');
  const flat = (s) => s.toLowerCase().replace(/[+\s]+/g, ' ');
  let index;
  let at = -1;

  const load = () => {
    index ??= fetch(find.dataset.index)
      .then((r) => r.json())
      .then((all) =>
        all.map((e) => ({ ...e, t: flat(e.title), all: flat(`${e.title} ${e.in} ${e.text}`) })),
      )
      .catch(() => {
        index = undefined;
        return null;
      });
    return index;
  };
  /** How well an entry fits, or 0 when a word is not in it. */
  function score(e, words, phrase) {
    if (!words.every((w) => e.all.includes(w))) return 0;
    if (e.t === phrase) return 100;
    let n = 1;
    if (e.t.startsWith(phrase)) n += 50;
    else if (` ${e.t}`.includes(` ${phrase}`)) n += 40;
    n += (30 * words.filter((w) => ` ${e.t}`.includes(` ${w}`)).length) / words.length;
    if (e.all.includes(phrase)) n += 5;
    // Of two that fit as well, the one with less else in its name.
    return n - Math.min(e.t.length, 90) / 100;
  }
  /** Text with the words you typed marked. */
  function marked(text, words) {
    const span = document.createElement('span');
    const safe = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    text.split(new RegExp(`(${safe})`, 'gi')).forEach((part, i) => {
      if (i % 2) span.append(Object.assign(document.createElement('mark'), { textContent: part }));
      else span.append(part);
    });
    return span;
  }
  function around(text, words) {
    const low = text.toLowerCase();
    const from = Math.min(...words.map((w) => low.indexOf(w)).filter((i) => i >= 0), text.length);
    if (from === text.length || from < 60)
      return text.slice(0, 130) + (text.length > 130 ? '...' : '');
    const start = text.indexOf(' ', from - 45) + 1;
    return `...${text.slice(start, start + 120)}${text.length > start + 120 ? '...' : ''}`;
  }
  const options = () => [...list.children];
  function pick(i) {
    at = i;
    options().forEach((o, n) => {
      o.setAttribute('aria-selected', String(n === i));
    });
    if (i < 0) input.removeAttribute('aria-activedescendant');
    else {
      input.setAttribute('aria-activedescendant', `found-${i}`);
      options()[i].scrollIntoView({ block: 'nearest' });
    }
  }
  function open(yes) {
    box.hidden = !yes;
    input.setAttribute('aria-expanded', String(yes && list.children.length > 0));
    if (!yes) pick(-1);
  }
  async function search() {
    const phrase = flat(input.value).trim();
    if (!phrase) return open(false);
    const all = await load();
    if (flat(input.value).trim() !== phrase) return;
    const words = phrase.split(' ');
    const hits = (all ?? [])
      .map((e) => [score(e, words, phrase), e])
      .filter(([n]) => n > 0)
      .sort((a, b) => b[0] - a[0])
      .slice(0, 8);
    list.replaceChildren(
      ...hits.map(([, e], i) => {
        const a = document.createElement('a');
        a.href = e.url === 'index.html' ? './' : e.url;
        a.id = `found-${i}`;
        a.tabIndex = -1;
        a.setAttribute('role', 'option');
        const name = document.createElement('b');
        name.append(marked(e.title, words));
        const where = document.createElement('small');
        where.textContent = e.in;
        a.append(name, where, marked(around(e.text, words), words));
        return a;
      }),
    );
    const none = all
      ? 'Nothing found. Try fewer or other words.'
      : 'The search did not load. Try again.';
    status.textContent = hits.length ? `${hits.length} found` : none;
    status.classList.toggle('quiet', hits.length > 0);
    open(true);
    pick(hits.length ? 0 : -1);
  }
  input.addEventListener('focus', load);
  input.addEventListener('input', search);
  input.addEventListener('focus', () => input.value && search());
  input.addEventListener('keydown', (e) => {
    const n = list.children.length;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n && !box.hidden) {
      e.preventDefault();
      pick((at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
    } else if (e.key === 'Enter' && at >= 0 && !box.hidden) {
      e.preventDefault();
      options()[at].click();
    } else if (e.key === 'Escape' && !box.hidden) {
      e.preventDefault();
      open(false);
    }
  });
  // A result on this same page only moves it, so the list has to go by itself.
  list.addEventListener('click', (e) => {
    if (!e.target.closest('a') || e.ctrlKey || e.metaKey || e.shiftKey) return;
    open(false);
    input.blur();
  });
  document.addEventListener('pointerdown', (e) => !find.contains(e.target) && open(false));
  find.addEventListener('focusout', (e) => !find.contains(e.relatedTarget) && open(false));
  // Keeps the focus in the box while a result is pressed.
  list.addEventListener('pointerdown', (e) => e.preventDefault());
  document.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    e.preventDefault();
    input.focus();
    input.select();
  });
})();
