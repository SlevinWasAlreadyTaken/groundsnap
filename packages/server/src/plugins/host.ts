/**
 * Plugin host: finds plugins (built-in or from module paths), validates each configured feed
 * instance against its plugin, and builds the feed sources, widgets and setup routes.
 */
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import express, { type RequestHandler, type Router } from "express";
import { safeEqual, sha256 } from "../auth/secrets.js";
import type { FeedDescriptor, FeedService, FeedSource } from "@groundsnap/core";
import type { CalendarSource } from "@groundsnap/core";
import type { Clock } from "@groundsnap/core";
import type { WidgetProvider } from "@groundsnap/core";
import alertmanager from "@groundsnap/plugin-alertmanager";
import googleCalendar from "@groundsnap/plugin-google-calendar";
import anilist from "@groundsnap/plugin-anilist";
import spotify from "@groundsnap/plugin-spotify";
import {
  PLUGIN_API_VERSION,
  type FeedInstance,
  type GroundSnapPlugin,
  type PluginContext,
  type PluginStore,
  type RequireScope,
  type WebhookRequest,
  type WebhookResult,
} from "@groundsnap/plugin-api";
import youtube from "@groundsnap/plugin-youtube";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyPlugin = GroundSnapPlugin<any>;

export const BUILTIN_PLUGINS: AnyPlugin[] = [googleCalendar, alertmanager, youtube, anilist, spotify];

export interface FeedInstanceConfig {
  id: string;
  label: string;
  plugin: string;
  color?: string;
  refreshMinutes?: number;
  options: Record<string, unknown>;
  /** Shared secret for the feed's webhook (Bearer token, or the key for a plugin's signature check). */
  webhookSecret?: string;
}

function checkPlugin(value: unknown, from: string): AnyPlugin {
  const p = value as Partial<AnyPlugin> | undefined;
  const makes = typeof p?.createSource === "function" || typeof p?.createCalendarSource === "function";
  if (!p || typeof p !== "object" || typeof p.id !== "string" || !makes || !p.options) {
    throw new Error(`${from} does not export a GroundSnap plugin as its default export`);
  }
  if (p.apiVersion !== PLUGIN_API_VERSION) {
    throw new Error(`Plugin ${p.id} (${from}) targets plugin API ${String(p.apiVersion)}; this server runs ${PLUGIN_API_VERSION}`);
  }
  if (!/^[a-z0-9-]+$/.test(p.id)) throw new Error(`Plugin id "${p.id}" must be lowercase letters, digits and dashes`);
  return p as AnyPlugin;
}

/** Loads community plugins. A relative path is read from the working directory. */
export async function loadPlugins(specifiers: string[], builtins: AnyPlugin[] = BUILTIN_PLUGINS): Promise<AnyPlugin[]> {
  const all = [...builtins];
  for (const spec of specifiers) {
    const target = spec.startsWith(".") || spec.startsWith("/") ? pathToFileURL(resolve(spec)).href : spec;
    const mod = (await import(target)) as { default?: unknown };
    const plugin = checkPlugin(mod.default, spec);
    if (all.some((p) => p.id === plugin.id)) throw new Error(`Two plugins use the id "${plugin.id}"`);
    all.push(plugin);
  }
  return all;
}

/** What the HTTP layer needs to show a plugin instance on the admin page and mount its routes. */
export interface PluginMount {
  instanceId: string;
  label: string;
  pluginName: string;
  hasConnect: boolean;
  status(): Promise<{ connected: boolean; detail?: string }>;
  router(requireOwner: RequestHandler, requireScope: RequireScope): Router;
}

/** What the HTTP layer needs to receive pushes for one feed at POST /hooks/<feed id>. */
export interface WebhookMount {
  feedId: string;
  /** A feed takes changes; a calendar is re-synced. */
  target: "feed" | "calendar";
  authenticate(req: WebhookRequest): Promise<boolean>;
  receive(req: WebhookRequest): Promise<WebhookResult>;
}

export interface PluginHostDeps {
  clock: Clock;
  fetch: typeof fetch;
  publicUrl: URL;
  storeFor: (instanceId: string) => PluginStore;
  log?: (message: string) => void;
}

export interface BuiltFeeds {
  sources: FeedSource[];
  /** Calendars from calendar plugins, to sync and merge with the iCal ones. */
  calendars: CalendarSource[];
  mounts: PluginMount[];
  webhooks: WebhookMount[];
  /** Widgets need the FeedService, which needs the sources: call this once it exists. */
  widgets(feeds: FeedService): WidgetProvider[];
}

/**
 * Builds plugin instances: feeds (configured under "feeds") and calendars from calendar plugins
 * (configured under "sources", next to the iCal calendars).
 */
export function buildFeeds(
  configs: FeedInstanceConfig[],
  plugins: AnyPlugin[],
  deps: PluginHostDeps,
  calendarConfigs: FeedInstanceConfig[] = [],
): BuiltFeeds {
  const byId = new Map(plugins.map((p) => [p.id, p]));
  const seen = new Set<string>();
  type Built = { plugin: AnyPlugin; instance: FeedInstance<unknown>; ctx: PluginContext; secret?: string } & (
    | { target: "feed"; source: FeedSource }
    | { target: "calendar"; calendar: CalendarSource }
  );
  const built: Built[] = [];

  const all = [...configs.map((c) => ({ cfg: c, target: "feed" as const })), ...calendarConfigs.map((c) => ({ cfg: c, target: "calendar" as const }))];
  for (const { cfg, target } of all) {
    const what = target === "feed" ? "Feed" : "Source";
    if (seen.has(cfg.id)) throw new Error(`Two ${target === "feed" ? "feeds" : "sources"} use the id "${cfg.id}"`);
    seen.add(cfg.id);
    const plugin = byId.get(cfg.plugin);
    if (!plugin) throw new Error(`${what} "${cfg.id}" uses unknown plugin "${cfg.plugin}" (known: ${[...byId.keys()].join(", ")})`);
    if (target === "calendar" && !plugin.createCalendarSource) throw new Error(`Source "${cfg.id}": plugin "${plugin.id}" is not a calendar; list it under "feeds"`);
    if (target === "feed" && !plugin.createSource) throw new Error(`Feed "${cfg.id}": plugin "${plugin.id}" is a calendar; list it under "sources"`);
    const parsed = plugin.options.safeParse(cfg.options);
    if (!parsed.success) {
      // Never echo option values: they may hold secrets.
      const where = parsed.error.issues.map((i) => i.path.join(".") || "(options)").join(", ");
      throw new Error(`${what} "${cfg.id}": invalid options at ${where}`);
    }
    const instance: FeedInstance<unknown> = {
      id: cfg.id,
      label: cfg.label,
      refreshMinutes: cfg.refreshMinutes ?? plugin.defaultRefreshMinutes,
      options: parsed.data,
      ...(cfg.color ? { color: cfg.color } : {}),
    };
    if (cfg.webhookSecret !== undefined && !plugin.webhook) throw new Error(`${what} "${cfg.id}": plugin "${plugin.id}" takes no webhook`);
    if (cfg.webhookSecret !== undefined && cfg.webhookSecret.length < 24) {
      throw new Error(`${what} "${cfg.id}": webhookSecret must be at least 24 characters`);
    }
    const ctx: PluginContext = {
      fetch: deps.fetch,
      clock: deps.clock,
      store: deps.storeFor(cfg.id),
      publicUrl: deps.publicUrl,
      log: deps.log ?? ((m) => console.log(`[${plugin.id}] ${m}`)),
      ...(cfg.webhookSecret !== undefined
        ? { webhook: { url: new URL(`/hooks/${encodeURIComponent(cfg.id)}`, deps.publicUrl).href, secret: cfg.webhookSecret } }
        : {}),
    };
    if (plugin.webhook && cfg.webhookSecret === undefined) ctx.log(`${cfg.id}: no webhookSecret, so its webhook is off`);
    const secret = cfg.webhookSecret !== undefined ? { secret: cfg.webhookSecret } : {};
    if (target === "calendar") {
      built.push({ plugin, instance, ctx, target, calendar: plugin.createCalendarSource!(instance, ctx), ...secret });
      continue;
    }
    const source = plugin.createSource!(instance, ctx);
    if (!source.fetchItems && cfg.webhookSecret === undefined) {
      throw new Error(`Feed "${cfg.id}" can only receive pushes: set webhookSecret, or the options that let it pull`);
    }
    built.push({ plugin, instance, ctx, target, source, ...secret });
  }

  const mounts: PluginMount[] = built
    .filter((b) => b.plugin.setup)
    .map(({ plugin, instance, ctx }) => {
      const setup = plugin.setup!;
      return {
        instanceId: instance.id,
        label: instance.label,
        pluginName: plugin.name,
        hasConnect: true,
        status: () => setup.status(instance, ctx),
        router(requireOwner, requireScope) {
          const router = express.Router();
          setup.routes(router, instance, ctx, requireOwner, requireScope);
          return router;
        },
      };
    });

  const webhooks: WebhookMount[] = built
    .filter((b) => b.plugin.webhook && b.secret !== undefined)
    .map(({ plugin, instance, ctx, secret, target }) => {
      const hook = plugin.webhook!;
      const key = secret!;
      return {
        feedId: instance.id,
        target,
        async authenticate(req) {
          if (hook.verify) return hook.verify(req, key, instance, ctx);
          const header = req.headers.authorization ?? "";
          const token = header.startsWith("Bearer ") ? header.slice(7) : "";
          // Compare hashes so the check takes the same time whatever the token length.
          return token.length > 0 && safeEqual(sha256(token), sha256(key));
        },
        receive: async (req) => hook.receive(req, instance, ctx),
      };
    });

  const feedsBuilt = built.flatMap((b) => (b.target === "feed" ? [b] : []));
  return {
    sources: feedsBuilt.map((b) => b.source),
    calendars: built.flatMap((b) => (b.target === "calendar" ? [b.calendar] : [])),
    mounts,
    webhooks,
    widgets(feeds) {
      const out: WidgetProvider[] = [];
      for (const plugin of plugins) {
        if (!plugin.createWidgets) continue;
        const instances: FeedDescriptor[] = feedsBuilt.filter((b) => b.plugin === plugin).map((b) => b.source.descriptor);
        if (instances.length === 0) continue;
        out.push(...plugin.createWidgets({ feeds, clock: deps.clock, instances }));
      }
      return out;
    },
  };
}
