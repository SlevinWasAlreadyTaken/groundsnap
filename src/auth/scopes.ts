/**
 * Scopes a client can be granted. One read scope per data domain, so the owner
 * can give a widget the calendar but not the mail, for example.
 * Every scope is read-only: GroundSnap does not write to any source yet.
 */
export const SCOPES = {
  "calendar:read": "Read your merged calendars",
  "media:read": "Read your media feeds (YouTube, AniList, Spotify)",
  "mail:read": "Read alerts extracted from your mail (listings, tickets)",
  "ops:read": "Read operations data: monitoring alerts, incidents",
  "widgets:read": "Read widget snapshots (summaries built from the scopes above)",
} as const;

export type Scope = keyof typeof SCOPES;

export const ALL_SCOPES = Object.keys(SCOPES) as Scope[];

export const isScope = (value: string): value is Scope => value in SCOPES;

/** Keep only known scopes, without duplicates, in a stable order. */
export function normalizeScopes(values: Iterable<string>): Scope[] {
  const wanted = new Set(values);
  return ALL_SCOPES.filter((s) => wanted.has(s));
}
