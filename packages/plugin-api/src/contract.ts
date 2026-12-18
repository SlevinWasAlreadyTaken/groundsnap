/**
 * The plugin contract. A plugin adds one kind of feed source (YouTube, AniList, Spotify, a mailbox...)
 * and, optionally, widgets that show it and an account-connection flow.
 *
 * Built-in plugins live in plugins/<id>/ (workspace packages). External plugins are ES modules whose default export
 * is a GroundSnapPlugin, listed in the Server's spec.plugins (config/groundsnap.yaml). A plugin runs inside the
 * server with its rights: only install plugins whose code you trust. See docs/plugins.md.
 */
import type { Router, RequestHandler } from "express";
import type { z } from "zod";
import type { FeedChanges, FeedDescriptor, FeedDomain, FeedService, FeedSource } from "@groundsnap/core";
import type { CalendarSource, Clock } from "@groundsnap/core";
import type { WidgetProvider } from "@groundsnap/core";

/** Plugin API version. Bumped on breaking changes; a plugin declares the one it was written for. */
export const PLUGIN_API_VERSION = 1;

/** Small persistent key-value store, namespaced per feed instance (e.g. a refresh token). */
export interface PluginStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface PluginContext {
  /** fetch, injectable so tests never touch the network. */
  fetch: typeof fetch;
  clock: Clock;
  store: PluginStore;
  /** Public origin of the server, for OAuth redirect URIs. */
  publicUrl: URL;
  log: (message: string) => void;
  /**
   * Set when the instance has a webhookSecret: where the outside service must send pushes, and the
   * secret it must present. A plugin that registers its own subscription (Google's watch channels)
   * uses both.
   */
  webhook?: { url: string; secret: string };
}

export interface FeedInstance<Options> {
  id: string;
  label: string;
  color?: string;
  refreshMinutes: number;
  options: Options;
}

export interface WidgetContext {
  feeds: FeedService;
  clock: Clock;
  /** This plugin's configured instances. */
  instances: FeedDescriptor[];
}

/** Express middleware that admits only authorized clients holding at least one of the scopes. */
export type RequireScope = (...scopes: string[]) => RequestHandler;

/** Optional account connection (OAuth with the outside service), shown on the admin page. */
export interface PluginSetup<Options> {
  /** Whether the instance is ready to sync, for the admin page. */
  status(instance: FeedInstance<Options>, ctx: PluginContext): Promise<{ connected: boolean; detail?: string }>;
  /**
   * Routes mounted under /plugins/<instance id>/. `requireOwner` protects owner-only routes (the
   * admin session). `requireScope(...scopes)` protects data routes: it lets through a client that the
   * owner authorized (OAuth token, device token, or allowed Tailscale device) with at least one of the
   * scopes, and records the call in the audit log. A route named "connect" is linked from the admin page.
   * `requireScope` is passed by servers from December 2026 on; a plugin that needs it must not mount
   * its data routes without it.
   */
  routes(router: Router, instance: FeedInstance<Options>, ctx: PluginContext, requireOwner: RequestHandler, requireScope?: RequireScope): void;
}

/**
 * Throw this from webhook.receive when the payload itself is wrong: the caller gets 400 and should
 * not retry. Any other error (the tool's API is down...) answers 503, so a caller that retries
 * (Pub/Sub, Alertmanager) sends it again later.
 */
export class WebhookPayloadError extends Error {
  override name = "WebhookPayloadError";
}

/** An incoming webhook call, as the plugin sees it. */
export interface WebhookRequest {
  /** Parsed JSON body, or undefined if the body is not JSON. */
  body: unknown;
  /** Raw body bytes, for signature checks (HMAC over the exact payload). */
  raw: Buffer;
  /** Lowercased header names. */
  headers: Record<string, string | undefined>;
}

/**
 * Push: the outside tool calls POST /hooks/<feed id>. The server handles transport (route, size
 * limit, rate limit, audit); the plugin only translates the payload into FeedChanges.
 *
 * Authentication: by default the server requires `Authorization: Bearer <webhookSecret>`, with
 * webhookSecret set on the feed in the config. A tool that signs its payload instead (an HMAC
 * header) implements `verify`; the feed's webhookSecret is passed to it as the shared key.
 */
export interface PluginWebhook<Options> {
  verify?(req: WebhookRequest, secret: string, instance: FeedInstance<Options>, ctx: PluginContext): boolean | Promise<boolean>;
  /**
   * Either the changes themselves (the payload carries the data, like Alertmanager), or RESYNC
   * when the payload only says "something changed" (Google): the server then pulls that source now.
   */
  receive(req: WebhookRequest, instance: FeedInstance<Options>, ctx: PluginContext): WebhookResult | Promise<WebhookResult>;
}

/** Answer of a webhook that only signals a change: pull this source now. */
export const RESYNC = { resync: true } as const;
export type WebhookResult = FeedChanges | typeof RESYNC;
export const isResync = (r: WebhookResult): r is typeof RESYNC => "resync" in r;

export interface GroundSnapPlugin<Options = unknown> {
  apiVersion: typeof PLUGIN_API_VERSION;
  /** Used as "plugin" in the config, e.g. "youtube". Lowercase letters, digits, dashes. */
  id: string;
  name: string;
  description: string;
  /** "calendar" for a plugin that provides calendar events (merged with the other calendars). */
  domain: FeedDomain | "calendar";
  defaultRefreshMinutes: number;
  /** Validates the "options" object of each configured instance. */
  options: z.ZodType<Options>;
  /** A feed plugin provides this... */
  createSource?(instance: FeedInstance<Options>, ctx: PluginContext): FeedSource;
  /** ...a calendar plugin (domain "calendar") provides this instead. */
  createCalendarSource?(instance: FeedInstance<Options>, ctx: PluginContext): CalendarSource;
  createWidgets?(ctx: WidgetContext): WidgetProvider[];
  setup?: PluginSetup<Options>;
  /** Optional push. A source may also have no fetchItems at all (push only). */
  webhook?: PluginWebhook<Options>;
}

/** Identity helper that keeps the Options type inferred from the schema. */
export function definePlugin<Options>(plugin: GroundSnapPlugin<Options>): GroundSnapPlugin<Options> {
  return plugin;
}

/** Builds a FeedDescriptor from an instance, for createSource implementations. */
export function descriptorOf(plugin: { id: string; domain: FeedDomain }, instance: FeedInstance<unknown>): FeedDescriptor {
  return {
    id: instance.id,
    label: instance.label,
    plugin: plugin.id,
    domain: plugin.domain,
    refreshMinutes: instance.refreshMinutes,
    ...(instance.color ? { color: instance.color } : {}),
  };
}
