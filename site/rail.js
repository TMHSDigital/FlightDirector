// Marks the section on screen in the side list, as the app marks the flight you are on. Two that sit
// side by side are on screen together: the one the visitor chose wins, or else the first.
(() => {
  const links = [...document.querySelectorAll('.rail nav a[href^="#"]')];
  const shown = new Set();
  function mark() {
    const on = links.filter((a) => shown.has(a.hash.slice(1)));
    const at = on.find((a) => a.hash === location.hash) ?? on[0];
    if (!at) return;
    for (const a of links) {
      if (a === at) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    }
  }
  const watch = new IntersectionObserver(
    (list) => {
      for (const { target, isIntersecting } of list) {
        if (isIntersecting) shown.add(target.id);
        else shown.delete(target.id);
      }
      mark();
    },
    { rootMargin: '-35% 0px -60%' },
  );
  for (const a of links) watch.observe(document.getElementById(a.hash.slice(1)));
  addEventListener('hashchange', mark);
})();
