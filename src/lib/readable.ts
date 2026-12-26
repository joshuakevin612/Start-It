import { helperName, TASK_STATES } from "./names";

/** Turn the record's internal names into words, and drop codes that mean nothing to a person. */
const words = (s: string) => s.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const ACTIONS: Record<string, string> = {
  "approval.approve": "Said yes to a helper",
  "approval.reject": "Said no to a helper",
  "approval.request": "Asked for permission",
  "bay.open": "Started a helper",
  "bay.prompt": "Gave a helper its instruction",
  "brief.edit": "Edited the write-up",
  "chat.clear": "Deleted the Assistant conversation",
  "claim.acquire": "Reserved files",
  "claim.release": "Freed files",
  "cofounder.clear": "Deleted the Advice conversation",
  "cofounder.reply": "Gave advice",
  "crm.add": "Added a person",
  "crm.add_note": "Added a note about a person",
  "crm.delete": "Deleted a person",
  "crm.draft": "Drafted an email",
  "crm.send": "Sent an email",
  "crm.set_follow_up": "Set a reminder",
  "crm.set_stage": "Changed where things stand with a person",
  "crm.set_tags": "Changed a person’s tags",
  "dir.create": "Created a folder",
  emergency_stop: "Stopped everything",
  "file.recycle": "Moved a file to the Recycle Bin",
  "file.rename": "Renamed a file",
  "file.write": "Changed a file",
  "gatekeeper.block": "Stopped a password from being saved",
  "gatekeeper.install": "Turned on the safety checks",
  "git.commit": "Saved a version",
  "git.init": "Started saving versions",
  "git.stage": "Picked a file for the next version",
  "git.unstage": "Left a file out of the next version",
  "gmail.check": "Checked the Gmail connection",
  "growth.delete": "Deleted a draft",
  "growth.discover": "Searched for events and conversations",
  "growth.edit": "Edited a draft",
  "growth.generate": "Wrote a draft",
  "growth.set_status": "Decided on a draft",
  "kanban.create": "Added a task",
  "kanban.created": "Added a task",
  "kanban.edit": "Edited a task",
  "kanban.move": "Moved a task",
  "key.remove": "Removed a key",
  "key.save": "Saved a key",
  "landing.deploy": "Published the website",
  "landing.design": "Changed the website’s design",
  "landing.edit": "Changed the website",
  "landing.generate": "Wrote the website",
  "landing.restore": "Brought back an earlier website",
  "landing.save": "Saved website edits",
  "leads.export_csv": "Saved people as a spreadsheet",
  "leads.sync": "Checked for sign-ups",
  "linkedin.connect": "Connected LinkedIn",
  "linkedin.disconnect": "Disconnected LinkedIn",
  "linkedin.token_saved": "Connected LinkedIn",
  "model.reply": "Answered a question",
  "moodboard.analyze": "Read the design of a website",
  "moodboard.delete": "Deleted a design",
  "moodboard.refine": "Adjusted a design",
  "moodboard.rename": "Renamed a design",
  "prospector.add_to_people": "Added a company to People",
  "prospector.dismiss": "Hid a company",
  "prospector.draft_icp": "Described the ideal customer",
  "prospector.restore": "Showed a hidden company again",
  "prospector.save_icp": "Saved the ideal customer",
  "prospector.search": "Searched for companies",
  "provider.delete": "Removed an AI account",
  "provider.save": "Saved an AI account",
  "relay.send": "Sent a message",
  "review.run": "Looked for problems in the changes",
  "review.to_task": "Turned a problem into a task",
  "schedule.add": "Added a schedule",
  "schedule.delete": "Deleted a schedule",
  "schedule.pause": "Paused a schedule",
  "schedule.resume": "Resumed a schedule",
  "settings.close_to_tray": "Changed a setting",
  "shiplog.approve": "Approved a post",
  "shiplog.delete": "Deleted a post",
  "shiplog.edit": "Edited a post",
  "shiplog.generate": "Wrote a post",
  "shiplog.mark_posted": "Marked a post as posted",
  "shiplog.publish": "Published a post",
  "shiplog.reject": "Threw a post away",
  "shiplog.schedule": "Scheduled a post",
  "spark.question": "Asked about the idea",
  "spark.start": "Wrote up the idea",
  "task.add": "Added a task",
  "task.approve": "Approved a task",
  "task.delete": "Deleted a task",
  "task.reject": "Sent a task back",
  "task.start": "Started a task",
  "task.submit": "Finished a task, ready to be checked",
  "task.verify": "Checked a finished task",
  "terminal.close": "Closed a terminal",
  "terminal.open": "Opened a terminal",
  "testimonials.add": "Added a customer quote",
  "testimonials.delete": "Deleted a customer quote",
  "testimonials.set_status": "Decided on a customer quote",
  "testimonials.sync": "Checked for customer quotes",
  "tests.auto_off": "Turned automatic checks off",
  "tests.auto_on": "Turned automatic checks on",
  "tests.run": "Checked the project",
  "tests.stop": "Stopped a check",
  "venture.create": "Added an idea",
  "venture.delete": "Deleted an idea",
  "venture.link_workspace": "Connected an idea to a folder",
  "venture.rename": "Renamed an idea",
  "vercel.blob_connect": "Connected the sign-up storage",
  "vercel.blob_create": "Created the sign-up storage",
  "vercel.connect": "Connected Vercel",
  "vercel.deploy": "Published a website",
  "vercel.disconnect": "Disconnected Vercel",
  "vercel.link": "Linked a website to this folder",
  "vercel.token_saved": "Connected Vercel",
  "verify.command": "Changed how the project is checked",
  "warroom.run": "Reviewed the idea",
  "window.close_to_tray": "Kept running in the background",
  "workspace.open": "Opened a project folder",
};

export const plainAction = (action: string) => ACTIONS[action] ?? capital(words(action));

/** "user" is the owner; anything else is a helper. */
export const plainActor = helperName;

/** "ok" needs no words; a failure is said plainly. */
export const plainOutcome = (outcome: string) => (outcome === "ok" ? "" : capital(words(outcome)));

/** Long ids (UUIDs, version hashes, deployment ids, bare numbers) are removed; names stay. */
/** Records whose target is only an internal number: the title already says everything there is to say. */
const NUMBER_ONLY =
  /^(bay\.prompt|brief|chat|cofounder|crm|emergency|gatekeeper|gmail|growth|kanban\.(created|edit)|landing\.(edit|generate)|moodboard\.(delete|refine)|prospector|provider\.delete|review|settings|shiplog|spark|task|terminal|testimonials|tests|venture|verify|warroom)/;

/** What a record was about, in words, or "" when there is nothing useful to add to its title. */
export function plainAbout(action: string, target: string): string {
  if (NUMBER_ONLY.test(action)) return "";
  if (action === "kanban.move") {
    const state = TASK_STATES[target.split(" to ")[1]?.trim() ?? ""];
    return state ? `to ${state}` : "";
  }
  if (action === "relay.send") return `to ${helperName(target)}`;
  if (action === "bay.open") return helperName(target.split(" ")[0]);
  return plainTarget(target);
}

export function plainTarget(target: string): string {
  return target
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/\b(dpl|prj|store)_[A-Za-z0-9]+\b/g, "")
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/gi, "")
    .replace(/\bv[0-9a-f]{20,}\b/gi, "")
    .replace(/#\d+/g, "")
    .replace(/^\s*\d+\b/, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^->\s*|\s*->$/g, "");
}
