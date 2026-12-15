/**
 * The clock inside a report video page (./index.js puts it in a <script>).
 * Everything on screen is a function of one time `t` in seconds —
 * `window.render(t)` — so the renderer can step frame by frame and every
 * frame is the same on every run. Nothing here reads data: the page arrives
 * with its figures already written in by the server; this only moves them.
 *
 *   section[data-start][data-dur]   a scene; fades in and out at its edges
 *   .in[data-in][data-fx]           enters at data-in (s into the scene): up | side | zoom | fade
 *   [data-count]                    counts up to its value (data-dec decimals, data-at start)
 *   [data-w] / [data-h]             a bar grows to its width / height in %
 *   [data-draw]                     an SVG line draws itself
 *   [data-ring]                     a ring fills to its percent
 */
export const RUNTIME = String.raw`
(() => {
  const scenes = [...document.querySelectorAll('section[data-start]')].map((el) => ({ el, start: +el.dataset.start, dur: +el.dataset.dur }));
  const total = +document.body.dataset.total;
  const ease = (x) => 1 - Math.pow(1 - Math.min(Math.max(x, 0), 1), 3);
  const back = (x) => { x = Math.min(Math.max(x, 0), 1); const c = 1.4; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
  const fmt = (n, d) => Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  for (const path of document.querySelectorAll('[data-draw]')) {
    const len = path.getTotalLength();
    path.dataset.len = len;
    path.style.strokeDasharray = len;
    path.style.strokeDashoffset = len;
  }
  const bar = document.getElementById('progress');
  window.TOTAL = total;
  window.render = (t) => {
    if (bar) bar.style.transform = 'scaleX(' + Math.min(t / total, 1) + ')';
    for (const s of scenes) {
      const local = t - s.start;
      const on = local >= 0 && local < s.dur;
      if (!on) { s.el.style.opacity = '0'; s.el.style.visibility = 'hidden'; continue; }
      s.el.style.visibility = 'visible';
      s.el.style.opacity = String(Math.min(ease(local / 0.4), ease((s.dur - local) / 0.35)));
      for (const n of s.el.querySelectorAll('.in')) {
        const p = ease((local - (+n.dataset.in || 0)) / 0.6);
        const fx = n.dataset.fx || 'up';
        n.style.opacity = String(p);
        n.style.transform = fx === 'side' ? 'translateX(' + ((1 - p) * -40) + 'px)'
          : fx === 'zoom' ? 'scale(' + (0.86 + 0.14 * back((local - (+n.dataset.in || 0)) / 0.7)) + ')'
          : fx === 'fade' ? 'none'
          : 'translateY(' + ((1 - p) * 30) + 'px)';
      }
      for (const n of s.el.querySelectorAll('[data-count]')) {
        const p = ease((local - (+n.dataset.at || 0)) / 1.4);
        n.textContent = fmt(+n.dataset.count * p, +n.dataset.dec || 0);
      }
      for (const n of s.el.querySelectorAll('[data-w]')) n.style.width = (+n.dataset.w * ease((local - (+n.dataset.at || 0)) / 1.1)) + '%';
      for (const n of s.el.querySelectorAll('[data-h]')) n.style.height = (+n.dataset.h * ease((local - (+n.dataset.at || 0)) / 1.1)) + '%';
      for (const n of s.el.querySelectorAll('[data-draw]')) n.style.strokeDashoffset = String(+n.dataset.len * (1 - ease((local - (+n.dataset.at || 0)) / 2.6)));
      for (const n of s.el.querySelectorAll('[data-show]')) n.style.opacity = String(ease((local - +n.dataset.show) / 0.5));
      for (const n of s.el.querySelectorAll('[data-ring]')) {
        const c = +n.dataset.c;
        n.style.strokeDashoffset = String(c * (1 - (Math.min(+n.dataset.ring, 100) / 100) * ease((local - (+n.dataset.at || 0)) / 1.3)));
      }
    }
  };
  window.render(0);
})();
`;
