// Phase 3 pages: Kanban board, Dashboard, Deployments, Shiplog, Tests and reviews.
import "./devops.css";
import { NeedFolder } from "../../components/EmptyState";
import { useStore } from "../../store";
import Board from "./Board";
import Dashboard from "./Dashboard";
import Deploy from "./Deploy";
import Shiplog from "./Shiplog";
import Tests from "./Tests";

export type DevopsView = "board" | "dashboard" | "deploy" | "shiplog" | "tests";
export const DEVOPS_VIEWS: { id: DevopsView; label: string }[] = [
  { id: "board", label: "Board" },
  { id: "dashboard", label: "Dashboard" },
  { id: "tests", label: "Tests" },
  { id: "deploy", label: "Deploy" },
  { id: "shiplog", label: "Shiplog" },
];

const TITLES: Record<DevopsView, string> = { board: "Board", dashboard: "Dashboard", tests: "Tests", deploy: "Deploy", shiplog: "Shiplog" };

export default function DevopsPage({ view }: { view: DevopsView }) {
  const workspace = useStore((s) => s.workspace);
  if (!workspace) {
    return (
      <div className="page">
        <h2>{TITLES[view]}</h2>
        <NeedFolder what={`${TITLES[view]} works on your project folder.`} />
      </div>
    );
  }
  // Keyed by folder, so nothing from the previous one lingers.
  const key = workspace.id;
  const workspaceId = workspace.id;
  return (
    <div className="page dv">
      {view === "board" && <Board key={key} workspaceId={workspaceId} />}
      {view === "dashboard" && <Dashboard key={key} workspaceId={workspaceId} />}
      {view === "tests" && <Tests key={key} workspaceId={workspaceId} />}
      {view === "deploy" && <Deploy key={key} workspaceId={workspaceId} />}
      {view === "shiplog" && <Shiplog key={key} workspaceId={workspaceId} />}
    </div>
  );
}
