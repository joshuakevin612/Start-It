import { useEffect, useState } from "react";

/** A score that counts up once when it arrives. Shown at once if motion is turned off. */
export default function CountUp({ to }: { to: number }) {
  const [n, setN] = useState(() => (matchMedia("(prefers-reduced-motion: reduce)").matches ? to : 0));
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setN(to);
    const start = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const t = Math.min(1, (now - start) / 700);
      setN(Math.round(to * (1 - (1 - t) ** 3)));
      if (t < 1) frame = requestAnimationFrame(tick);
    });
    // A hidden window pauses frames; make sure the real number still lands.
    const done = setTimeout(() => setN(to), 900);
    return () => (cancelAnimationFrame(frame), clearTimeout(done));
  }, [to]);
  return <>{n}</>;
}
