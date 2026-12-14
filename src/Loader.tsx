import { useEffect, useRef, useState } from "react";
import logo from "./assets/logo.png";

/** The opening screen: the star flies in, the name rises letter by letter, then the app is revealed. Click, Enter, Space or Esc skips it. */
const STAGES = ["Lighting the stars", "Charting your path", "Waking the AI helpers", "Ready for take-off"];
const TOTAL = 2200;

export default function Loader() {
  const reduced = useRef(matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [pct, setPct] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    if (gone) return;
    // With animations off in Windows: the same screen, still, for a moment.
    const total = reduced.current ? 700 : TOTAL;
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / total);
      // quick start, a slow middle, then a rush to the end, like a real load
      const eased = t < 0.5 ? 0.8 * t + 0.1 * Math.sin(t * Math.PI * 2) * 0 : 0.4 + (t - 0.5) * 1.2;
      setPct(Math.round(Math.min(1, eased) * 100));
      if (t < 1) raf = requestAnimationFrame(tick);
      else setLeaving(true);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [gone]);

  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => setGone(true), 800);
    return () => clearTimeout(t);
  }, [leaving]);

  useEffect(() => {
    if (gone) return;
    const skip = (e: KeyboardEvent) => ["Enter", " ", "Escape"].includes(e.key) && (setPct(100), setLeaving(true));
    window.addEventListener("keydown", skip);
    return () => window.removeEventListener("keydown", skip);
  }, [gone]);

  if (gone) return null;
  const stage = STAGES[Math.min(STAGES.length - 1, Math.floor((pct / 100) * STAGES.length))];
  const skip = () => (setPct(100), setLeaving(true));
  return (
    <div className={`loader${leaving ? " leaving" : ""}`} role="status" aria-label="StartIt is loading" onClick={skip}>
      <div className="loader-box">
        <div className="loader-star">
          <i />
          <i />
          <img src={logo} width={104} height={104} alt="" />
        </div>
        <h1 aria-label="StartIt">
          {[..."StartIt"].map((letter, i) => (
            <span key={i} aria-hidden="true" style={{ animationDelay: `${350 + i * 70}ms` }}>
              {letter}
            </span>
          ))}
        </h1>
        <p>Find out if anyone wants your idea</p>
        <div className="loader-bar" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </div>
        <div className="loader-line">
          <span>▶ {pct >= 100 ? "Ready" : stage}…</span>
          <b>{pct}%</b>
        </div>
      </div>
      <button className="loader-skip" onClick={skip}>
        Click
        <br />
        to skip
      </button>
    </div>
  );
}
