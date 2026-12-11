/** Reactive cards: a light that follows the pointer and a gentle tilt. One delegated listener, no per-card work. */
const CARDS = ".now, .path li, .step-head, .step-next, .lp-card, .lp-banner, .dv-tile, .approval, .keys-row, .testimonial, .howto:has(.howto-head[aria-expanded='true']), .dialog";
const TILT = ".now, .path li";

let active: HTMLElement | null = null;

function release(el: HTMLElement | null) {
  if (!el) return;
  el.style.removeProperty("--rx");
  el.style.removeProperty("--ry");
}

/** Tables show as cards, so each value needs its column name next to it. */
function labelTables() {
  document.querySelectorAll("table").forEach((table) => {
    const names = Array.from(table.querySelectorAll("thead th")).map((th) => (th.textContent ?? "").trim());
    if (!names.length) return;
    table.querySelectorAll("tbody tr").forEach((tr) => {
      Array.from(tr.children).forEach((cell, i) => {
        if (names[i] && cell.getAttribute("data-label") !== names[i]) cell.setAttribute("data-label", names[i]);
      });
    });
  });
}

export function initFx() {
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => ((queued = false), labelTables()));
  }).observe(document.body, { childList: true, subtree: true });
  labelTables();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  document.addEventListener(
    "pointermove",
    (e) => {
      const target = e.target instanceof Element ? (e.target.closest(CARDS) as HTMLElement | null) : null;
      if (active && active !== target) release(active);
      active = target;
      if (!target) return;
      const r = target.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      target.style.setProperty("--mx", `${x}px`);
      target.style.setProperty("--my", `${y}px`);
      if (target.matches(TILT) && r.width < 900) {
        target.style.setProperty("--ry", `${((x / r.width) - 0.5) * 3.2}deg`);
        target.style.setProperty("--rx", `${(0.5 - y / r.height) * 3.2}deg`);
      }
    },
    { passive: true },
  );
  document.addEventListener("pointerleave", () => (release(active), (active = null)), true);
}
