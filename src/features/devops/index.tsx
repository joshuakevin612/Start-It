// Pages about one project folder: to-do list, progress, checks, websites and posts.
import "./devops.css";
import { NeedFolder } from "../../components/EmptyState";
import { useStore } from "../../store";
import PageBar from "../journey/PageBar";
import Board from "./Board";
import Dashboard from "./Dashboard";
import Deploy from "./Deploy";
import Shiplog from "./Shiplog";
import Tests from "./Tests";

export type DevopsView = "board" | "dashboard" | "deploy" | "shiplog" | "tests";
export const DEVOPS_VIEWS: { id: DevopsView; label: string }[] = [
  { id: "board", label: "To-do" },
  { id: "dashboard", label: "Progress" },
  { id: "tests", label: "Checks" },
  { id: "deploy", label: "Websites" },
  { id: "shiplog", label: "Posts" },
];

const NEEDS: Record<DevopsView, string> = {
  board: "Your to-do list belongs to a project folder.",
  dashboard: "Progress is counted from a project folder.",
  tests: "Checks run on a project folder.",
  deploy: "Websites are linked to a project folder.",
  shiplog: "Posts are written from the work in a project folder.",
};
const PAGES = { board: Board, dashboard: Dashboard, tests: Tests, deploy: Deploy, shiplog: Shiplog };

export default function DevopsPage({ view }: { view: DevopsView }) {
  const workspace = useStore((s) => s.workspace);
  const Page = PAGES[view];
  return (
    <div className="page dv">
      {workspace ? (
        // Keyed by folder, so nothing from the previous one lingers.
        <Page key={workspace.id} workspaceId={workspace.id} />
      ) : (
        <>
          <PageBar title={DEVOPS_VIEWS.find((v) => v.id === view)!.label} />
          <div className="panel narrow">
            <NeedFolder what={NEEDS[view]} />
          </div>
        </>
      )}
    </div>
  );
}
