/** Turn the record's internal names into words, and drop codes that mean nothing to a person. */
const words = (s: string) => s.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const plainAction = (action: string) => capital(words(action));

/** "user" is the owner; anything else is the name of a helper. */
export const plainActor = (actor: string) => (actor === "user" ? "You" : capital(actor.replace(/^agent:/, "")));

/** Long ids (UUIDs, version hashes, deployment ids, bare numbers) are removed; names stay. */
export function plainTarget(target: string): string {
  return target
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/\b(dpl|prj|store)_[A-Za-z0-9]+\b/g, "")
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/gi, "")
    .replace(/#\d+/g, "")
    .replace(/^\s*\d+\b/, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^->\s*|\s*->$/g, "");
}
