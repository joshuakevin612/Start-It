import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { launchpadApi, type LandingPage } from "../../ipc/launchpad";

type Site = { page: LandingPage; html: string };

/** The last page read for each idea, so Home and Website can show it at once. null means "no page yet". */
export const useSites = create<{ sites: Record<string, Site | null> }>(() => ({ sites: {} }));

export async function loadSite(ventureId: string): Promise<Site | null> {
  const page = await launchpadApi.landing(ventureId);
  const site = page ? { page, html: await launchpadApi.landingPreview(page.id) } : null;
  useSites.setState((s) => ({ sites: { ...s.sites, [ventureId]: site } }));
  return site;
}

const WIDTHS = { computer: 1280, phone: 390 } as const;
export type Device = keyof typeof WIDTHS;

/** The preview never runs code, so scripts are left out instead of being blocked one by one. */
const still = (html: string, scroll: boolean) =>
  html.replace(/<script\b(?![^>]*ld\+json)[^>]*>[\s\S]*?<\/script>/gi, "").replace("</head>", `<style>html{scrollbar-width:none;${scroll ? "" : "overflow:hidden"}}</style></head>`);

/** The real page at its real width, scaled to fit the space it is given. */
export default function SitePreview({ html, device = "computer", busy = false, inert = false }: { html: string; device?: Device; busy?: boolean; inert?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  // A changed page wipes in from the top; the first one simply appears.
  const first = useRef(html);
  const changed = html !== first.current;
  const width = WIDTHS[device];
  const scale = size.w ? Math.min(1, size.w / width) : 1;
  return (
    <div ref={box} className={`site${busy ? " is-busy" : ""}`} data-device={device}>
      <iframe
        key={changed ? html.length + html.slice(0, 4000) : "first"}
        className={`lp-preview${changed ? " is-new" : ""}`}
        title="Your website"
        sandbox=""
        tabIndex={inert ? -1 : undefined}
        srcDoc={still(html, !inert)}
        style={{ width, height: size.h ? size.h / scale : "100%", transform: `scale(${scale})`, marginLeft: Math.max(0, (size.w - width * scale) / 2) }}
      />
    </div>
  );
}
