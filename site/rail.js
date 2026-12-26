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
    const [n, r] = [nav.getBoundingClientRect(), a.getBoundingClientRect()];
    if (r.top < n.top) nav.scrollTop += r.top - n.top - 8;
    else if (r.bottom > n.bottom) nav.scrollTop += r.bottom - n.bottom + 8;
  };
  // The demo's card takes room from the list when it comes: the current entry stays in sight.
  new ResizeObserver(() => {
    const here = nav.querySelector('[aria-current]');
    if (here && nav.offsetParent) reveal(here);
  }).observe(nav);
  const links = [...nav.querySelectorAll('a[href^="#"]')];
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
  choose(location.hash);
})();
