/**
 * Alertmanager (Prometheus): the alerts firing right now, for widgets, screens and AI agents.
 *
 * Two ways in, use one or both:
 * - push: add GroundSnap as a webhook receiver in Alertmanager. Alerts appear within seconds,
 *   and disappear when Alertmanager reports them resolved (keep send_resolved: true).
 * - pull: give `url`, and GroundSnap reads GET /api/v2/alerts on a schedule. On its own it works
 *   behind a firewall that blocks the webhook; with push, it is a resync that corrects missed events.
 *
 * Options:
 *   url: Alertmanager base URL, e.g. http://alertmanager:9093 (optional if you only use push).
 *   token: Bearer token, if Alertmanager sits behind an authenticating proxy (optional).
 *   includeSuppressed: also show silenced and inhibited alerts (default false).
 *
 * Feed setting (not an option): webhookSecret, the Bearer token Alertmanager must send.
 */
import { z } from "zod";
import type { FeedChanges, FeedItem, StoredFeedItem } from "../../core/feeds.js";
import { FeedListWidget } from "../../core/feed-widgets.js";
import { definePlugin, descriptorOf } from "../types.js";

const options = z.object({
  url: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//.test(u), "must be http or https")
    .optional(),
  token: z.string().min(1).optional(),
  includeSuppressed: z.boolean().default(false),
});

const labelSet = z.record(z.string(), z.string());

/** One alert from GET /api/v2/alerts (gettableAlert). */
const apiAlert = z.object({
  fingerprint: z.string(),
  labels: labelSet,
  annotations: labelSet,
  startsAt: z.string(),
  endsAt: z.string().optional(),
  generatorURL: z.string().optional(),
  status: z.object({ state: z.string(), silencedBy: z.array(z.string()).optional(), inhibitedBy: z.array(z.string()).optional() }),
});

/** Webhook payload, version 4. */
const webhookPayload = z.object({
  version: z.literal("4"),
  status: z.string(),
  truncatedAlerts: z.number().optional(),
  externalURL: z.string().optional(),
  alerts: z.array(
    z.object({
      status: z.enum(["firing", "resolved"]),
      fingerprint: z.string(),
      labels: labelSet,
      annotations: labelSet,
      startsAt: z.string(),
      endsAt: z.string().optional(),
      generatorURL: z.string().optional(),
    }),
  ),
});

const SEVERITY_RANK: Record<string, number> = { critical: 0, page: 0, error: 1, high: 1, warning: 2, info: 3 };
const rank = (severity: unknown) => SEVERITY_RANK[String(severity ?? "").toLowerCase()] ?? 2;

function alertItem(a: {
  fingerprint: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: string;
  generatorURL?: string | undefined;
  state: string;
}): FeedItem {
  const severity = a.labels.severity ?? null;
  const where = a.labels.service ?? a.labels.job ?? null;
  const subtitle = [severity, where, a.labels.instance].filter(Boolean).join(" · ");
  const started = new Date(a.startsAt);
  return {
    id: a.fingerprint,
    kind: "alert",
    title: a.annotations.summary ?? a.labels.alertname ?? "Alert",
    ...(subtitle ? { subtitle } : {}),
    // Only link to a web page: generatorURL is usually the Prometheus graph of the rule.
    ...(a.generatorURL && /^https?:\/\//.test(a.generatorURL) ? { url: a.generatorURL } : {}),
    ...(Number.isNaN(started.getTime()) ? {} : { publishedAt: started }),
    data: {
      alertname: a.labels.alertname ?? null,
      severity,
      state: a.state,
      description: a.annotations.description ?? null,
      runbook_url: a.annotations.runbook_url ?? null,
      labels: a.labels,
    },
  };
}

/** GET /api/v2/alerts → items. Suppressed (silenced, inhibited) alerts are dropped unless asked. */
export function parseAlertmanagerAlerts(json: unknown, includeSuppressed = false): FeedItem[] {
  return z
    .array(apiAlert)
    .parse(json)
    .filter((a) => includeSuppressed || a.status.state === "active")
    .map((a) => alertItem({ ...a, state: a.status.state }));
}

/** Webhook payload → changes: firing alerts are added or updated, resolved ones removed. */
export function parseAlertmanagerWebhook(json: unknown): FeedChanges & { truncated: number } {
  const payload = webhookPayload.parse(json);
  return {
    upsert: payload.alerts.filter((a) => a.status === "firing").map((a) => alertItem({ ...a, state: "active" })),
    remove: payload.alerts.filter((a) => a.status === "resolved").map((a) => a.fingerprint),
    truncated: payload.truncatedAlerts ?? 0,
  };
}

/** The most severe alert, then the oldest of those (it has been going on longest). */
function worst(items: StoredFeedItem[]): StoredFeedItem | undefined {
  return [...items].sort(
    (a, b) => rank(a.data?.severity) - rank(b.data?.severity) || (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0),
  )[0];
}

export default definePlugin({
  apiVersion: 1,
  id: "alertmanager",
  name: "Alertmanager",
  description: "Alerts firing now, from Prometheus Alertmanager, by webhook (push) or API (pull).",
  domain: "ops",
  defaultRefreshMinutes: 5,
  options,

  createSource(instance, ctx) {
    const { url, token, includeSuppressed } = instance.options;
    const descriptor = descriptorOf({ id: "alertmanager", domain: "ops" }, instance);
    if (!url) return { descriptor };
    return {
      descriptor,
      async fetchItems() {
        const res = await ctx.fetch(new URL("/api/v2/alerts", url).href, {
          headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`Alertmanager: HTTP ${res.status}`);
        return parseAlertmanagerAlerts(await res.json(), includeSuppressed);
      },
    };
  },

  webhook: {
    receive(req, instance, ctx) {
      const changes = parseAlertmanagerWebhook(req.body);
      if (changes.truncated > 0) {
        ctx.log(`alertmanager ${instance.id}: ${changes.truncated} alerts were truncated by max_alerts; the next pull will add them`);
      }
      return { upsert: changes.upsert, remove: changes.remove };
    },
  },

  createWidgets({ feeds, clock, instances }) {
    if (instances.length === 0) return [];
    return [
      new FeedListWidget(feeds, clock, {
        id: "alerts-now",
        title: "Alerts",
        sourceIds: instances.map((i) => i.id),
        query: () => ({ kinds: ["alert"], limit: 50 }),
        highlight: worst,
        refreshMinutes: 1,
        max: { small: 0, medium: 2, large: 6 },
      }),
    ];
  },
});
