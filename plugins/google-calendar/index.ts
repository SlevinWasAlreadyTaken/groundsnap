/**
 * Google Calendar through the Calendar API: fresher than the secret iCal address (which Google
 * refreshes only every few hours), and with push: Google calls GroundSnap as soon as the calendar
 * changes, and GroundSnap re-reads it.
 *
 * - Pull: events in the sync window, recurring events expanded (events.list, singleEvents=true),
 *   at each calendar sync (SYNC_INTERVAL_MINUTES).
 * - Push (optional): with a webhookSecret and an https PUBLIC_URL, each sync also keeps a Google
 *   "watch" channel open (renewed before it expires). Google's notification carries no event data,
 *   only "something changed", so the server answers it by re-syncing this calendar.
 *
 * Read-only: the only scope asked is calendar.events.readonly. Setup: docs/setup/google-calendar.md.
 *
 * Options:
 *   clientId, clientSecret: your Google Cloud OAuth client ("env:VAR").
 *   calendarId: "primary" (default) or a calendar id from Google Calendar's settings.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { safeEqual, sha256 } from "@groundsnap/plugin-api";
import type { CalendarEvent, TimeWindow } from "@groundsnap/core";
import { oauthAccess, oauthSetup, type OAuthService } from "@groundsnap/plugin-api";
import { definePlugin, RESYNC, type FeedInstance, type PluginContext } from "@groundsnap/plugin-api";

const options = z.object({
  clientId: z.string().min(10),
  clientSecret: z.string().min(10),
  calendarId: z.string().min(1).default("primary"),
});
type Options = z.infer<typeof options>;

const API = "https://www.googleapis.com/calendar/v3";

const GOOGLE: OAuthService = {
  name: "Google",
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  scopes: "https://www.googleapis.com/auth/calendar.events.readonly",
  clientAuth: "post",
  // offline: get a refresh token. consent: Google only returns it on a consent screen.
  authorizeParams: { access_type: "offline", prompt: "consent" },
};

const when = z.object({ dateTime: z.string().optional(), date: z.string().optional(), timeZone: z.string().optional() });
const googleEvent = z.object({
  id: z.string(),
  iCalUID: z.string().optional(),
  status: z.string().optional(),
  eventType: z.string().optional(),
  summary: z.string().optional(),
  location: z.string().optional(),
  start: when.optional(),
  end: when.optional(),
});
const eventsPage = z.object({ items: z.array(googleEvent).default([]), nextPageToken: z.string().optional() });
const channel = z.object({ id: z.string(), resourceId: z.string(), expiration: z.union([z.string(), z.number()]).optional() });

/** An all-day date ("2026-12-25") is a local day, like an iCal DATE value. */
function toDate(w: z.infer<typeof when> | undefined): { at: Date; allDay: boolean } | undefined {
  if (w?.dateTime) return { at: new Date(w.dateTime), allDay: false };
  const m = w?.date && /^(\d{4})-(\d{2})-(\d{2})$/.exec(w.date);
  if (m) return { at: new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])), allDay: true };
  return undefined;
}

/** events.list pages → CalendarEvents. Cancelled instances and working-location entries are dropped. */
export function parseGoogleEvents(pages: unknown[], sourceId: string): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (const page of pages) {
    for (const e of eventsPage.parse(page).items) {
      if (e.status === "cancelled" || e.eventType === "workingLocation") continue;
      const start = toDate(e.start);
      const end = toDate(e.end) ?? start;
      if (!start || !end) continue;
      out.push({
        sourceId,
        // The iCal UID is what Proton and other calendars share, so the same meeting merges.
        uid: e.iCalUID ?? e.id,
        title: e.summary || "(no title)",
        start: start.at,
        end: end.at,
        allDay: start.allDay,
        ...(e.location ? { location: e.location } : {}),
      });
    }
  }
  return out;
}

const RENEW_BEFORE_MS = 24 * 3600_000;

function client(instance: FeedInstance<Options>, ctx: PluginContext) {
  const access = oauthAccess(GOOGLE, instance, ctx);

  async function call(path: string, init: RequestInit = {}): Promise<unknown> {
    const res = await ctx.fetch(`${API}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${await access.token()}`, accept: "application/json", ...init.headers },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401) access.invalidate();
    if (!res.ok) throw new Error(`Google Calendar ${path.split("?")[0]}: HTTP ${res.status}`);
    return res.status === 204 ? null : res.json();
  }

  const calendarPath = `/calendars/${encodeURIComponent(instance.options.calendarId)}`;

  return {
    async events(window: TimeWindow): Promise<unknown[]> {
      const pages: unknown[] = [];
      let pageToken: string | undefined;
      do {
        const q = new URLSearchParams({
          timeMin: window.from.toISOString(),
          timeMax: window.to.toISOString(),
          singleEvents: "true",
          maxResults: "2500",
          ...(pageToken ? { pageToken } : {}),
        });
        const page = await call(`${calendarPath}/events?${q}`);
        pages.push(page);
        pageToken = eventsPage.parse(page).nextPageToken;
      } while (pageToken && pages.length < 20);
      return pages;
    },

    /** Keeps one watch channel open; replaces it a day before it expires. */
    async ensureWatch(): Promise<void> {
      const hook = ctx.webhook;
      if (!hook) return;
      if (ctx.publicUrl.protocol !== "https:") return; // Google only calls https addresses.
      const expires = Number((await ctx.store.get("watch_expiration")) ?? 0);
      const sameAddress = (await ctx.store.get("watch_address")) === hook.url;
      if (sameAddress && expires - ctx.clock.now().getTime() > RENEW_BEFORE_MS) return;

      const opened = channel.parse(
        await call(`${calendarPath}/events/watch`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          // Google sends the token back in X-Goog-Channel-Token with every notification.
          body: JSON.stringify({ id: randomUUID(), type: "web_hook", address: hook.url, token: hook.secret }),
        }),
      );
      const old = { id: await ctx.store.get("watch_id"), resourceId: await ctx.store.get("watch_resource") };
      await ctx.store.set("watch_id", opened.id);
      await ctx.store.set("watch_resource", opened.resourceId);
      await ctx.store.set("watch_address", hook.url);
      await ctx.store.set("watch_expiration", String(Number(opened.expiration ?? 0)));
      ctx.log(`${instance.id}: Google push on until ${new Date(Number(opened.expiration ?? 0)).toISOString()}`);
      // Close the channel it replaces, so Google stops calling for it.
      if (old.id && old.resourceId) {
        await call("/channels/stop", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: old.id, resourceId: old.resourceId }),
        }).catch((err) => ctx.log(`${instance.id}: could not stop old channel: ${String(err)}`));
      }
    },
  };
}

export default definePlugin({
  apiVersion: 1,
  id: "google-calendar",
  name: "Google Calendar",
  description: "A Google calendar through the Calendar API, read-only, with push updates when the server is reachable over https.",
  domain: "calendar",
  defaultRefreshMinutes: 15,
  options,

  createCalendarSource(instance, ctx) {
    const api = client(instance, ctx);
    return {
      descriptor: { id: instance.id, label: instance.label, ...(instance.color ? { color: instance.color } : {}) },
      async fetchEvents(window) {
        const events = parseGoogleEvents(await api.events(window), instance.id);
        // Push is a bonus: if opening the channel fails, the pull still works.
        await api.ensureWatch().then(
          () => ctx.store.delete("watch_error"),
          async (err) => {
            ctx.log(`${instance.id}: push not set up: ${String(err)}`);
            await ctx.store.set("watch_error", err instanceof Error ? err.message : String(err));
          },
        );
        return events;
      },
    };
  },

  webhook: {
    // Google repeats the channel token we chose (the feed's webhookSecret) in this header.
    verify(req, secret) {
      const token = req.headers["x-goog-channel-token"] ?? "";
      return token.length > 0 && safeEqual(sha256(token), sha256(secret));
    },
    async receive(req, instance, ctx) {
      // A channel replaced at renewal may still send a few calls: ignore them.
      if (req.headers["x-goog-channel-id"] !== (await ctx.store.get("watch_id"))) return { upsert: [], remove: [] };
      // "sync" is Google's hello when a channel opens; "exists" means the calendar changed.
      if (req.headers["x-goog-resource-state"] === "sync") return { upsert: [], remove: [] };
      ctx.log(`${instance.id}: Google says the calendar changed`);
      return RESYNC;
    },
  },

  setup: oauthSetup<Options>(GOOGLE, async (_instance, ctx) => {
    if (!ctx.webhook) return "Pull only (no webhookSecret).";
    if (ctx.publicUrl.protocol !== "https:") return "Pull only: Google push needs an https PUBLIC_URL.";
    const error = await ctx.store.get("watch_error");
    if (error) return `Push failed, pull still works: ${error}`;
    const expires = Number((await ctx.store.get("watch_expiration")) ?? 0);
    return expires > ctx.clock.now().getTime()
      ? `Push on until ${new Date(expires).toISOString().slice(0, 16).replace("T", " ")} UTC.`
      : "Push not open yet: it opens at the next sync.";
  }),
});
