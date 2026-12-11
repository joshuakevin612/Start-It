import { useEffect, useRef } from "react";

/** The night sky behind the whole app: drifting, twinkling stars, a soft cursor glow and the odd shooting star. */

type Star = { x: number; y: number; z: number; r: number; phase: number; speed: number; hue: string; sparkle: boolean };
type Shoot = { x: number; y: number; vx: number; vy: number; life: number };

const TINTS = ["255,255,255", "255,255,255", "200,235,255", "150,225,245", "170,255,200", "255,236,190"];

export default function Starfield() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0, h = 0, dpr = 1, raf = 0, last = performance.now(), nextShoot = last + 4000;
    let stars: Star[] = [];
    const shoots: Shoot[] = [];
    const mouse = { x: 0, y: 0, tx: 0, ty: 0 };

    const build = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      el.width = w * dpr;
      el.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.min(110, Math.round((w * h) / 16000));
      stars = Array.from({ length: count }, () => {
        const z = Math.random();
        return {
          x: Math.random() * w, y: Math.random() * h, z,
          r: 0.4 + z * z * 1.7 + Math.random() * 0.3,
          phase: Math.random() * Math.PI * 2,
          speed: 0.5 + Math.random() * 1.6,
          hue: TINTS[Math.floor(Math.random() * TINTS.length)],
          sparkle: z > 0.86,
        };
      });
    };

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      mouse.x += (mouse.tx - mouse.x) * 0.05;
      mouse.y += (mouse.ty - mouse.y) * 0.05;
      ctx.clearRect(0, 0, w, h);
      for (const s of stars) {
        if (!reduced) {
          s.x -= (4 + s.z * 12) * dt;
          s.y -= (1 + s.z * 3) * dt;
          if (s.x < -10) s.x = w + 10;
          if (s.y < -10) s.y = h + 10;
        }
        const px = s.x + mouse.x * s.z * 26;
        const py = s.y + mouse.y * s.z * 26;
        const tw = reduced ? 0.8 : 0.55 + 0.45 * Math.sin(now / 1000 * s.speed + s.phase);
        const a = (0.25 + s.z * 0.75) * tw;
        ctx.fillStyle = `rgba(${s.hue},${a})`;
        ctx.beginPath();
        ctx.arc(px, py, s.r, 0, Math.PI * 2);
        ctx.fill();
        if (s.sparkle) {
          // a four-pointed twinkle, a little cousin of the logo star
          const len = s.r * (5 + 4 * tw);
          ctx.strokeStyle = `rgba(${s.hue},${a * 0.7})`;
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.moveTo(px - len, py); ctx.lineTo(px + len, py);
          ctx.moveTo(px, py - len); ctx.lineTo(px, py + len);
          ctx.stroke();
          const g = ctx.createRadialGradient(px, py, 0, px, py, len * 1.1);
          g.addColorStop(0, `rgba(${s.hue},${a * 0.18})`);
          g.addColorStop(1, `rgba(${s.hue},0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(px, py, len * 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      if (!reduced) {
        if (now > nextShoot) {
          nextShoot = now + 6000 + Math.random() * 9000;
          const a = Math.PI * (0.62 + Math.random() * 0.12);
          const sp = 520 + Math.random() * 260;
          shoots.push({ x: Math.random() * w * 0.9 + w * 0.1, y: Math.random() * h * 0.4, vx: Math.cos(a) * -sp * -1, vy: Math.sin(a) * sp * 0.6, life: 1 });
        }
        for (let i = shoots.length - 1; i >= 0; i--) {
          const s = shoots[i];
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          s.life -= dt * 0.9;
          if (s.life <= 0) { shoots.splice(i, 1); continue; }
          const tail = 120;
          const m = Math.hypot(s.vx, s.vy);
          const g = ctx.createLinearGradient(s.x, s.y, s.x - (s.vx / m) * tail, s.y - (s.vy / m) * tail);
          g.addColorStop(0, `rgba(220,248,255,${s.life})`);
          g.addColorStop(1, "rgba(95,216,240,0)");
          ctx.strokeStyle = g;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(s.x - (s.vx / m) * tail, s.y - (s.vy / m) * tail);
          ctx.stroke();
        }
      }
      if (!reduced && !document.hidden) raf = requestAnimationFrame(draw);
    };

    const onMove = (e: PointerEvent) => {
      mouse.tx = e.clientX / w - 0.5;
      mouse.ty = e.clientY / h - 0.5;
      document.documentElement.style.setProperty("--gx", `${e.clientX}px`);
      document.documentElement.style.setProperty("--gy", `${e.clientY}px`);
    };
    const onVis = () => {
      cancelAnimationFrame(raf);
      last = performance.now();
      if (!document.hidden) raf = requestAnimationFrame(draw);
    };
    build();
    raf = requestAnimationFrame(draw);
    window.addEventListener("resize", build);
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", build);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  return (
    <>
      <div className="sky" aria-hidden="true">
        <div className="sky-art sky-night" />
        <div className="sky-art sky-day" />
        <canvas ref={canvas} />
        <div className="sky-glow" />
      </div>
    </>
  );
}
