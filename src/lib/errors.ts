/** Turns the raw error text from the backend into one plain sentence, keeping the original as "details". */
export type PlainError = { message: string; details: string | null };

const RULES: [RegExp, string][] = [
  [/changed on disk/i, "That file was changed by something else while you had it open."],
  [/not a git repo|not a repository/i, "This folder does not keep saved versions yet. Open Saved versions and press “Start saving versions”."],
  [/gatekeeper blocked|looks like a (password|secret|key)/i, "There is a password or key in the files you are saving. Take it out, then save again."],
  [/401|403|unauthori[sz]ed|forbidden|invalid api key|incorrect api key|authentication|refused the (token|key)/i,
    "The service did not accept your key. It may be wrong, expired or out of credit. Check it on the Keys page."],
  [/429|rate limit|too many requests|quota|insufficient/i, "The service says you have asked too much or run out of credit. Wait a minute, or check your account."],
  [/no (ai |model )?provider|not configured|no api key|no key/i, "No AI account is connected yet. Add one on the Keys page."],
  [/timed? ?out|timeout/i, "It took too long to answer. Check your internet connection and try again."],
  [/error sending request|dns|connection (refused|reset|closed)|network|unreachable|could not (connect|reach)|failed to connect/i,
    "StartIt could not reach the internet or the service. Check your connection and try again."],
  [/outside the (workspace|folder)|escapes|path.*(not allowed|jail)/i, "StartIt only works inside the project folder you opened, and that is outside it."],
  [/permission denied|access is denied|os error 5\b/i, "Windows did not allow that. The file or folder may be open in another program."],
  [/no such file|not found.*(file|path)|os error 2\b|cannot find the (file|path)/i, "StartIt could not find that file or folder. It may have been moved or deleted."],
  [/claim/i, "A helper is working on those files right now. Wait for it to finish, or free the files under AI helpers, Safety."],
  [/tests are already running/i, "A check is already running."],
  [/set a test command first/i, "First tell StartIt how to check your project, on the Checks page."],
  [/did not reply with the structured|did not return usable data|reply did not match|wrong shape|wrote an empty/i, "The AI gave an answer StartIt could not use. Try again."],
  [/is too empty to (review|write)|no brief yet|has no brief|so there is a brief/i, "Describe your idea first, on the Idea page."],
  [/still waiting|cannot be started now|waits for \[/i, "That task has to wait for another one."],
  [/(started|changed) while you were/i, "That task changed in the meantime. Look at it again, then retry."],
];

/** The backend's own short words, as the pages say them. */
const WORDS: [RegExp, string][] = [
  [/\bventure name\b/gi, "idea's name"],
  [/\bventures?\b/gi, "idea"],
  [/\bbrief\b/gi, "write-up"],
  [/\blanding page\b/gi, "website"],
  [/\bcommits\b/gi, "saved versions"],
  [/\bcommit\b/gi, "saved version"],
  [/\bdesign profile\b/gi, "design"],
  [/\bprovider\b/gi, "AI account"],
  [/\bmodel id\b/gi, "AI name"],
  [/\bthe model\b/gi, "the AI"],
  [/\bBays?\b/g, "helper"],
  [/\bSquad\b/g, "team"],
  [/\bGatekeeper\b/g, "The password check"],
  [/\bleads\b/gi, "people"],
  [/\btestimonial\b/gi, "customer quote"],
  [/\bBlob (store|token)\b/g, "sign-up storage key"],
  [/\bdeployment\b/gi, "publishing"],
  [/\bworkspace\b/gi, "project folder"],
  [/\btask #\d+\b/gi, "that task"],
  [/\btodo\b/g, "“To do”"],
];

const TECHNICAL = /os error|\{|\}|\bhttp\b|status|0x[0-9a-f]+|panick|invoke|\\\\|stack|\bat \w+::|error:|exception|undefined|null\b|json|utf-8|_/i;

/** Plain words, a capital and a full stop. Anything in quotes is the owner's own text and stays as typed. */
function sentence(text: string): string {
  const plain = text
    .split(/("[^"]*"|“[^”]*”)/)
    .map((part, i) => (i % 2 ? part : WORDS.reduce((s, [from, to]) => s.replace(from, to), part)))
    .join("");
  const line = plain.charAt(0).toUpperCase() + plain.slice(1);
  return /[.!?”"]$/.test(line) ? line : `${line}.`;
}

export function plainError(raw: unknown): PlainError {
  const text = String(raw ?? "").trim();
  if (!text) return { message: "Something went wrong.", details: null };
  if (/stopped by you/i.test(text)) return { message: "You stopped it.", details: null };
  for (const [pattern, message] of RULES) if (pattern.test(text)) return { message, details: text };
  // Already a short, readable sentence written for people: only its words are made plain.
  if (text.length <= 160 && !TECHNICAL.test(text) && !text.includes("\n")) return { message: sentence(text), details: null };
  return { message: "That did not work. StartIt could not finish what you asked.", details: text };
}
