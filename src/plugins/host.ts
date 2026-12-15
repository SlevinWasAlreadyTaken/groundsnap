/**
 * Plugin host: finds plugins (built-in or from module paths), validates each configured feed
 * instance against its plugin, and builds the feed sources, widgets and setup routes.
 */
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import express, { type RequestHandler, type Router } from "express";
import { safeEqual, sha256 } from "../auth/secrets.js";
import type { FeedChanges, FeedDescriptor, FeedService, FeedSource } from "../core/feeds.js";
import type { Clock } from "../core/ports.js";
import type { WidgetProvider } from "../core/widgets.js";
import alertmanager from "./alertmanager/index.js";
import anilist from "./anilist/index.js";
import spotify from "./spotify/index.js";
import {
  PLUGIN_API_VERSION,
  type FeedInstance,
  type GroundSnapPlugin,
  type PluginContext,
  type PluginStore,
  type WebhookRequest,
} from "./types.js";
import youtube from "./youtube/index.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyPlugin = GroundSnapPlugin<any>;

export const BUILTIN_PLUGINS: AnyPlugin[] = [youtube, anilist, spotify, alertmanager];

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
  if (!p || typeof p !== "object" || typeof p.id !== "string" || typeof p.createSource !== "function" || !p.options) {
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
  router(requireOwner: RequestHandler): Router;
}

/** What the HTTP layer needs to receive pushes for one feed at POST /hooks/<feed id>. */
export interface WebhookMount {
  feedId: string;
  authenticate(req: WebhookRequest): boolean;
  receive(req: WebhookRequest): Promise<FeedChanges>;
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
  mounts: PluginMount[];
  webhooks: WebhookMount[];
  /** Widgets need the FeedService, which needs the sources: call this once it exists. */
  widgets(feeds: FeedService): WidgetProvider[];
}

export function buildFeeds(configs: FeedInstanceConfig[], plugins: AnyPlugin[], deps: PluginHostDeps): BuiltFeeds {
  const byId = new Map(plugins.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const built: { plugin: AnyPlugin; instance: FeedInstance<unknown>; ctx: PluginContext; source: FeedSource; secret?: string }[] = [];

  for (const cfg of configs) {
    if (seen.has(cfg.id)) throw new Error(`Two feeds use the id "${cfg.id}"`);
    seen.add(cfg.id);
    const plugin = byId.get(cfg.plugin);
    if (!plugin) throw new Error(`Feed "${cfg.id}" uses unknown plugin "${cfg.plugin}" (known: ${[...byId.keys()].join(", ")})`);
    const parsed = plugin.options.safeParse(cfg.options);
    if (!parsed.success) {
      // Never echo option values: they may hold secrets.
      const where = parsed.error.issues.map((i) => i.path.join(".") || "(options)").join(", ");
      throw new Error(`Feed "${cfg.id}": invalid options at ${where}`);
    }
    const instance: FeedInstance<unknown> = {
      id: cfg.id,
      label: cfg.label,
      refreshMinutes: cfg.refreshMinutes ?? plugin.defaultRefreshMinutes,
      options: parsed.data,
      ...(cfg.color ? { color: cfg.color } : {}),
    };
    const ctx: PluginContext = {
      fetch: deps.fetch,
      clock: deps.clock,
      store: deps.storeFor(cfg.id),
      publicUrl: deps.publicUrl,
      log: deps.log ?? ((m) => console.log(`[${plugin.id}] ${m}`)),
    };
    if (cfg.webhookSecret !== undefined && !plugin.webhook) throw new Error(`Feed "${cfg.id}": plugin "${plugin.id}" takes no webhook`);
    if (cfg.webhookSecret !== undefined && cfg.webhookSecret.length < 24) {
      throw new Error(`Feed "${cfg.id}": webhookSecret must be at least 24 characters`);
    }
    if (plugin.webhook && cfg.webhookSecret === undefined) ctx.log(`feed ${cfg.id}: no webhookSecret, so its webhook is off`);
    const source = plugin.createSource(instance, ctx);
    if (!source.fetchItems && cfg.webhookSecret === undefined) {
      throw new Error(`Feed "${cfg.id}" can only receive pushes: set webhookSecret, or the options that let it pull`);
    }
    built.push({ plugin, instance, ctx, source, ...(cfg.webhookSecret !== undefined ? { secret: cfg.webhookSecret } : {}) });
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
        router(requireOwner) {
          const router = express.Router();
          setup.routes(router, instance, ctx, requireOwner);
          return router;
        },
      };
    });

  const webhooks: WebhookMount[] = built
    .filter((b) => b.plugin.webhook && b.secret !== undefined)
    .map(({ plugin, instance, ctx, secret }) => {
      const hook = plugin.webhook!;
      const key = secret!;
      return {
        feedId: instance.id,
        authenticate(req) {
          if (hook.verify) return hook.verify(req, key, instance);
          const header = req.headers.authorization ?? "";
          const token = header.startsWith("Bearer ") ? header.slice(7) : "";
          // Compare hashes so the check takes the same time whatever the token length.
          return token.length > 0 && safeEqual(sha256(token), sha256(key));
        },
        receive: async (req) => hook.receive(req, instance, ctx),
      };
    });

  return {
    sources: built.map((b) => b.source),
    mounts,
    webhooks,
    widgets(feeds) {
      const out: WidgetProvider[] = [];
      for (const plugin of plugins) {
        if (!plugin.createWidgets) continue;
        const instances: FeedDescriptor[] = built.filter((b) => b.plugin === plugin).map((b) => b.source.descriptor);
        if (instances.length === 0) continue;
        out.push(...plugin.createWidgets({ feeds, clock: deps.clock, instances }));
      }
      return out;
    },
  };
}
