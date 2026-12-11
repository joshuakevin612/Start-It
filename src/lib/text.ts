export type Segment = { code: boolean; text: string; lang: string };

/** Split a reply into prose and fenced code blocks. An unclosed fence stays prose. */
export function segments(reply: string): Segment[] {
  const out: Segment[] = [];
  const fence = /^(`{3,})([\w+-]*)[^\n]*\n([\s\S]*?)^\1[ \t]*$/gm;
  let last = 0;
  for (const m of reply.matchAll(fence)) {
    if (m.index > last) out.push({ code: false, text: reply.slice(last, m.index), lang: "" });
    out.push({ code: true, text: m[3], lang: m[2] });
    last = m.index + m[0].length;
  }
  if (last < reply.length) out.push({ code: false, text: reply.slice(last), lang: "" });
  return out;
}

/** Keep the file's line endings when replacing its content. */
export function matchEol(proposed: string, current: string): string {
  const lf = proposed.replace(/\r\n/g, "\n");
  return current.includes("\r\n") ? lf.replace(/\n/g, "\r\n") : lf;
}

export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
