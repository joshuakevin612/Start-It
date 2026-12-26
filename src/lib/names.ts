/** The names people read for AI helpers and task states. The backend keeps its own short ids. */
export const HELPER_ROLES = {
  solo: { name: "Helper", does: "Works on its own" },
  lead: { name: "Planner", does: "Splits the goal into tasks" },
  maker: { name: "Builder", does: "Does the work" },
  critic: { name: "Checker", does: "Checks the work before it counts" },
} as const;

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "maker-2" → "Builder 2", "user" → "You". A name the owner chose is left alone. */
export function helperName(id: string): string {
  const plain = id.replace(/^agent:/, "").trim();
  if (plain === "user") return "You";
  if (plain === "all") return "Everyone";
  if (!plain) return "Any helper";
  const [, role, n] = plain.match(/^(lead|maker|critic|scheduled|agent)(?:-(\d+))?$/) ?? [];
  if (!role) return capital(plain);
  const name = role === "scheduled" ? "Scheduled helper" : role === "agent" ? "Helper" : HELPER_ROLES[role as "lead"].name;
  return n ? `${name} ${n}` : name;
}

export const TASK_STATES: Record<string, string> = {
  todo: "To do",
  doing: "Doing",
  verifying: "Being checked",
  review: "Needs your OK",
  done: "Done",
};
