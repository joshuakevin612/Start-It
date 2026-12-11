import type { ReactNode } from "react";
import { goTo } from "../nav";
import { useStore } from "../store";
import "./components.css";

/** Says what to do next, with a button where one helps. */
export default function EmptyState({ children, action, onAction, pad }: { children: ReactNode; action?: string; onAction?: () => void; pad?: boolean }) {
  return (
    <div className={`empty-state${pad ? " pad" : ""}`}>
      <p>{children}</p>
      {action && onAction && (
        <button className="primary" onClick={onAction}>
          {action}
        </button>
      )}
    </div>
  );
}

/** For pages that work on the open project folder. */
export function NeedFolder({ what, pad }: { what: string; pad?: boolean }) {
  const openFolder = useStore((s) => s.openFolder);
  return (
    <EmptyState pad={pad} action="Open a project folder" onAction={() => void openFolder()}>
      {what} First open a project folder: the folder on your computer where your project lives. If you do not have one yet,
      create an empty folder in Windows and open it here.
    </EmptyState>
  );
}

/** For anything that needs an AI key. */
export function NeedKey({ what }: { what: string }) {
  return (
    <EmptyState action="Add an AI key" onAction={() => goTo("keys")}>
      {what} needs an AI key, and none is added yet. The Keys page shows how to get one, step by step.
    </EmptyState>
  );
}
