/**
 * Just enough XML reading for Atom/RSS feeds: element text and attributes, entities decoded.
 * Not a general parser: feeds are flat and predictable, and this avoids a dependency.
 */
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const escapeTag = (tag: string) => tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** All <tag>...</tag> blocks (inner XML). */
export function blocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${escapeTag(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escapeTag(tag)}>`, "g");
  return [...xml.matchAll(re)].map((m) => m[1] ?? "");
}

/** Text of the first <tag>, CDATA unwrapped and entities decoded. */
export function text(xml: string, tag: string): string | undefined {
  const inner = blocks(xml, tag)[0];
  if (inner === undefined) return undefined;
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(inner);
  return (cdata ? cdata[1]! : decodeEntities(inner)).trim();
}

/** Attribute of the first <tag ...> (self-closing or not) that matches the optional filter. */
export function attr(xml: string, tag: string, name: string, where?: (attrs: string) => boolean): string | undefined {
  const re = new RegExp(`<${escapeTag(tag)}\\s([^>]*?)/?>`, "g");
  for (const m of xml.matchAll(re)) {
    const attrs = m[1] ?? "";
    if (where && !where(attrs)) continue;
    const v = new RegExp(`(?:^|\\s)${escapeTag(name)}="([^"]*)"`).exec(attrs);
    if (v) return decodeEntities(v[1]!);
  }
  return undefined;
}
