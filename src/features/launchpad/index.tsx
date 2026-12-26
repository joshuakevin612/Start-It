// The business pages: Idea, Review, Website, Design, Share, People, Customer quotes and Advice.
import { useEffect, type ReactNode } from "react";
import { goTo } from "../../nav";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import Cofounder from "./Cofounder";
import Landing from "./Landing";
import Leads from "./Leads";
import Moodboard from "./Moodboard";
import Share from "./Share";
import { useLaunchpad, useSelected } from "./state";
import Testimonials from "./Testimonials";
import VenturePage from "./Venture";
import WarRoom from "./WarRoom";

export type LaunchpadView = "venture" | "warroom" | "cofounder" | "moodboard" | "landing" | "leads" | "testimonials" | "share";
export const LAUNCHPAD_VIEWS: { id: LaunchpadView; label: string }[] = [
  { id: "venture", label: "Idea" },
  { id: "warroom", label: "Review" },
  { id: "landing", label: "Website" },
  { id: "moodboard", label: "Design" },
  { id: "share", label: "Share" },
  { id: "leads", label: "People" },
  { id: "testimonials", label: "Customer quotes" },
  { id: "cofounder", label: "Advice" },
];

export default function LaunchpadPage({ view }: { view: LaunchpadView }) {
  const { loaded, load } = useLaunchpad();
  const fail = useStore((s) => s.fail);
  const venture = useSelected();
  useEffect(() => {
    load().catch(fail);
  }, [load, fail]);

  let body: ReactNode = null;
  if (!loaded) body = null;
  else if (!venture)
    body = (
      <>
        <PageBar title={LAUNCHPAD_VIEWS.find((v) => v.id === view)!.label} />
        <div className="panel blank">
          <p>Start with an idea.</p>
          <button className="primary" onClick={() => goTo("start")}>
            Add your idea
          </button>
        </div>
      </>
    );
  else if (view === "venture") body = <VenturePage key={venture.id} venture={venture} />;
  else if (view === "warroom") body = <WarRoom key={venture.id} venture={venture} />;
  else if (view === "cofounder") body = <Cofounder key={venture.id} venture={venture} />;
  else if (view === "moodboard") body = <Moodboard key={venture.id} />;
  else if (view === "landing") body = <Landing key={venture.id} venture={venture} />;
  else if (view === "testimonials") body = <Testimonials key={venture.id} venture={venture} />;
  else if (view === "share") body = <Share key={venture.id} venture={venture} />;
  else body = <Leads key={venture.id} venture={venture} />;

  return <div className="page lp">{body}</div>;
}
