/**
 * Contract test kit: the suite every plugin runs, so a plugin is checked the same way whether it
 * lives in this monorepo or in another repository.
 *
 *   import { pluginContract, fakeFetch } from "@groundsnap/plugin-api/testing";
 *   pluginContract(plugin, { cases: [{ name: "a channel", options: {...}, fetch: fakeFetch({...}) }] });
 *
 * It needs vitest (an optional peer dependency) and runs offline: a request to any URL the case does
 * not answer fails the test, and the global fetch is disabled while a case runs.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  CalendarEvent,
  Clock,
  FeedChanges,
  FeedItem,
  FeedQuery,
  FeedRepository,
  FeedSyncState,
  StoredFeedItem,
  TimeWindow,
} from "@groundsnap/core";
import { FeedService } from "@groundsnap/core";
import {
  isResync,
  PLUGIN_API_VERSION,
  WebhookPayloadError,
  type FeedInstance,
  type GroundSnapPlugin,
  type PluginContext,
  type PluginStore,
  type WebhookRequest,
} from "./contract.js";

// ---- Fakes ------------------------------------------------------------------------------

export class MemoryPluginStore implements PluginStore {
  readonly values: Map<string, string>;
  constructor(initial: Record<string, string> = {}) {
    this.values = new Map(Object.entries(initial));
  }
  async get(key: string) {
    return this.values.get(key);
  }
  async set(key: string, value: string) {
    this.values.set(key, value);
  }
  async delete(key: string) {
    this.values.delete(key);
  }
}

/** A minimal FeedRepository, enough to run a plugin's widgets. */
export class MemoryFeedRepository implements FeedRepository {
  private readonly items = new Map<string, StoredFeedItem[]>();
  private readonly states = new Map<string, FeedSyncState>();
  async replaceItems(sourceId: string, items: FeedItem[], at: Date) {
    this.items.set(sourceId, items.map((i) => ({ ...i, sourceId })));
    this.states.set(sourceId, { sourceId, lastSuccessAt: at, lastAttemptAt: at, lastError: null, itemCount: items.length });
  }
  async applyChanges(sourceId: string, changes: FeedChanges, at: Date) {
    const drop = new Set([...changes.remove, ...changes.upsert.map((i) => i.id)]);
    const next = [...(this.items.get(sourceId) ?? []).filter((i) => !drop.has(i.id)), ...changes.upsert.map((i) => ({ ...i, sourceId }))];
    await this.replaceItems(sourceId, next, at);
  }
  async recordFailure(sourceId: string, error: string, at: Date) {
    const prev = this.states.get(sourceId);
    this.states.set(sourceId, { sourceId, lastSuccessAt: prev?.lastSuccessAt ?? null, lastAttemptAt: at, lastError: error, itemCount: prev?.itemCount ?? 0 });
  }
  async query(q: FeedQuery) {
    const time = (i: StoredFeedItem) => i.publishedAt?.getTime() ?? i.startsAt?.getTime() ?? 0;
    return [...this.items.values()]
      .flat()
      .filter((i) => (!q.sourceIds || q.sourceIds.includes(i.sourceId)) && (!q.kinds || q.kinds.includes(i.kind)))
      .filter((i) => !q.publishedSince || (i.publishedAt !== undefined && i.publishedAt >= q.publishedSince))
      .filter((i) => !q.startsBetween || (i.startsAt !== undefined && i.startsAt >= q.startsBetween.from && i.startsAt < q.startsBetween.to))
      .sort((a, b) => (q.startsBetween ? time(a) - time(b) : time(b) - time(a)))
      .slice(0, q.limit ?? 50);
  }
  async syncState(sourceId: string) {
    return this.states.get(sourceId);
  }
}

type Answer = Response | ((req: Request) => Response | Promise<Response>);

/**
 * A fetch that answers from a table and never touches the network. Keys are full URLs, or URL
 * prefixes ending with "*". Any other request throws, so an unexpected call fails the test.
 */
export function fakeFetch(routes: Record<string, Answer>, calls: string[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input instanceof Request ? input : String(input), init);
    calls.push(`${req.method} ${req.url}`);
    const exact = Object.entries(routes).find(([k]) => !k.endsWith("*") && URL.canParse(k) && new URL(k).href === req.url)?.[1];
    const prefix = Object.entries(routes).find(([k]) => k.endsWith("*") && req.url.startsWith(k.slice(0, -1)))?.[1];
    const answer = exact ?? prefix;
    if (!answer) throw new Error(`Unexpected request in a test: ${req.method} ${req.url}`);
    return typeof answer === "function" ? answer(req) : answer.clone();
  }) as typeof fetch;
}

export const fixedClock = (iso: string): Clock => ({ now: () => new Date(iso) });

export function testContext(opts: { now?: string; fetch?: typeof fetch; store?: PluginStore; publicUrl?: string; webhook?: { url: string; secret: string } } = {}): PluginContext {
  return {
    fetch: opts.fetch ?? fakeFetch({}),
    clock: fixedClock(opts.now ?? "2026-12-18T08:00:00Z"),
    store: opts.store ?? new MemoryPluginStore(),
    publicUrl: new URL(opts.publicUrl ?? "https://groundsnap.test"),
    log: () => {},
    ...(opts.webhook ? { webhook: opts.webhook } : {}),
  };
}

// ---- The suite ----------------------------------------------------------------------------

export interface ContractCase {
  name: string;
  /** Options as written in the Feed or Calendar spec, secret references already resolved. */
  options: unknown;
  fetch?: typeof fetch;
  /** Initial plugin store, e.g. a refresh token for a plugin that needs a sign-in. */
  store?: Record<string, string>;
  now?: string;
  /** Prepares outside state the case needs (a folder, a file). */
  before?: () => void | Promise<void>;
  /** At least one item or event is expected (default true). */
  expectData?: boolean;
  /** A webhook payload this plugin must accept. */
  webhook?: { body: unknown; headers?: Record<string, string> };
}

export interface ContractSpec {
  cases: ContractCase[];
  /** Options the schema must reject. */
  invalidOptions?: unknown[];
  /** A webhook payload the plugin must reject with WebhookPayloadError. */
  badWebhook?: unknown;
  /** A case where the outside service fails: pulling must reject, and its message must not contain `secrets`. */
  failure?: { options: unknown; fetch?: typeof fetch; store?: Record<string, string>; secrets?: string[] };
}

const FEED_DOMAINS = ["media", "mail", "ops"];
const WINDOW_DAYS = 30;

function instanceOf<O>(plugin: GroundSnapPlugin<O>, options: unknown): FeedInstance<O> {
  return { id: "contract", label: "Contract test", refreshMinutes: plugin.defaultRefreshMinutes, options: plugin.options.parse(options) };
}

function checkUrl(value: string | undefined, what: string) {
  if (value === undefined) return;
  const url = new URL(value);
  expect(["http:", "https:"], `${what} must be http(s): ${value}`).toContain(url.protocol);
}

function checkItems(items: FeedItem[]) {
  const ids = new Set<string>();
  for (const item of items) {
    expect(typeof item.id === "string" && item.id.length > 0, "item.id is a non-empty string").toBe(true);
    expect(ids.has(item.id), `item ids are unique within a pull (${item.id})`).toBe(false);
    ids.add(item.id);
    expect(item.kind, "item.kind").toMatch(/^[a-z][a-z0-9_]*$/);
    expect(typeof item.title, "item.title").toBe("string");
    for (const d of [item.publishedAt, item.startsAt]) if (d !== undefined) expect(Number.isNaN(d.getTime()), "dates are valid").toBe(false);
    checkUrl(item.url, "item.url");
    checkUrl(item.imageUrl, "item.imageUrl");
    if (item.data !== undefined) expect(() => JSON.stringify(item.data)).not.toThrow();
  }
}

function checkEvents(events: CalendarEvent[], sourceId: string) {
  for (const e of events) {
    expect(e.sourceId, "event.sourceId is the source's id").toBe(sourceId);
    expect(typeof e.uid === "string" && e.uid.length > 0, "event.uid").toBe(true);
    expect(typeof e.title, "event.title").toBe("string");
    expect(e.start.getTime() <= e.end.getTime(), `event ${e.uid} ends after it starts`).toBe(true);
    expect(typeof e.allDay, "event.allDay").toBe("boolean");
  }
}

/** Registers the contract suite for one plugin. Call it at the top level of a test file. */
export function pluginContract<O>(plugin: GroundSnapPlugin<O>, spec: ContractSpec): void {
  describe(`plugin contract: ${plugin.id}`, () => {
    const realFetch = globalThis.fetch;
    beforeEach(() => {
      globalThis.fetch = (() => Promise.reject(new Error("Plugins must use ctx.fetch, not the global fetch"))) as typeof fetch;
    });
    afterEach(() => {
      globalThis.fetch = realFetch;
    });

    it("declares valid metadata", () => {
      expect(plugin.apiVersion).toBe(PLUGIN_API_VERSION);
      expect(plugin.id).toMatch(/^[a-z0-9-]+$/);
      expect(plugin.name.length).toBeGreaterThan(0);
      expect(plugin.description.length).toBeGreaterThan(0);
      expect(Number.isInteger(plugin.defaultRefreshMinutes) && plugin.defaultRefreshMinutes > 0).toBe(true);
      if (plugin.domain === "calendar") {
        expect(typeof plugin.createCalendarSource, "a calendar plugin provides createCalendarSource").toBe("function");
        expect(plugin.createSource, "a calendar plugin does not provide createSource").toBeUndefined();
      } else {
        expect(FEED_DOMAINS).toContain(plugin.domain);
        expect(typeof plugin.createSource, "a feed plugin provides createSource").toBe("function");
      }
      expect(spec.cases.length, "the spec has at least one case").toBeGreaterThan(0);
    });

    it("rejects invalid options", () => {
      for (const bad of spec.invalidOptions ?? []) expect(plugin.options.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    });

    for (const c of spec.cases) {
      it(`pulls valid data: ${c.name}`, async () => {
        await c.before?.();
        const instance = instanceOf(plugin, c.options);
        const store = new MemoryPluginStore(c.store);
        const ctx = testContext({ ...(c.now ? { now: c.now } : {}), ...(c.fetch ? { fetch: c.fetch } : {}), store });
        const now = ctx.clock.now();

        if (plugin.domain === "calendar") {
          const source = plugin.createCalendarSource!(instance, ctx);
          expect(source.descriptor.id).toBe(instance.id);
          const window: TimeWindow = { from: new Date(now.getTime() - WINDOW_DAYS * 86_400_000), to: new Date(now.getTime() + WINDOW_DAYS * 86_400_000) };
          const events = await source.fetchEvents(window);
          checkEvents(events, instance.id);
          if (c.expectData !== false) expect(events.length, "the case returns events").toBeGreaterThan(0);
          return;
        }

        const source = plugin.createSource!(instance, ctx);
        expect(source.descriptor).toMatchObject({ id: instance.id, label: instance.label, plugin: plugin.id, domain: plugin.domain, refreshMinutes: instance.refreshMinutes });
        const items = source.fetchItems ? await source.fetchItems() : [];
        checkItems(items);
        if (c.expectData !== false && source.fetchItems) expect(items.length, "the case returns items").toBeGreaterThan(0);

        // Widgets read what the pull stored, and their snapshots are plain JSON.
        const repo = new MemoryFeedRepository();
        await repo.replaceItems(instance.id, items, now);
        const feeds = new FeedService([source], repo, ctx.clock);
        for (const widget of plugin.createWidgets?.({ feeds, clock: ctx.clock, instances: [source.descriptor] }) ?? []) {
          const d = widget.descriptor;
          expect(d.id).toMatch(/^[a-z0-9-]+$/);
          expect(d.refresh_minutes).toBeGreaterThan(0);
          expect(d.blocks.length).toBeGreaterThan(0);
          const snap = await widget.snapshot();
          expect(snap.widget_id).toBe(d.id);
          expect(Number.isNaN(Date.parse(snap.generated_at))).toBe(false);
          expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);
        }

        if (c.webhook && plugin.webhook) {
          const body = JSON.stringify(c.webhook.body);
          const req: WebhookRequest = { body: c.webhook.body, raw: Buffer.from(body), headers: c.webhook.headers ?? {} };
          const result = await plugin.webhook.receive(req, instance, ctx);
          if (!isResync(result)) {
            checkItems(result.upsert);
            expect(Array.isArray(result.remove)).toBe(true);
          }
        }
      });
    }

    if (plugin.webhook && spec.badWebhook !== undefined) {
      // The server answers 400 (and the caller stops retrying) only for these two errors.
      it("rejects a malformed webhook payload with WebhookPayloadError or a ZodError", async () => {
        const c = spec.cases[0]!;
        const instance = instanceOf(plugin, c.options);
        const req: WebhookRequest = { body: spec.badWebhook, raw: Buffer.from(JSON.stringify(spec.badWebhook) ?? ""), headers: {} };
        const err = await Promise.resolve()
          .then(() => plugin.webhook!.receive(req, instance, testContext()))
          .then(
            () => undefined,
            (e: unknown) => e,
          );
        expect(err instanceof WebhookPayloadError || (err instanceof Error && err.name === "ZodError"), "a payload error").toBe(true);
      });
    }

    if (spec.failure) {
      const f = spec.failure;
      it("fails loudly when the service fails, without echoing secrets", async () => {
        const instance = instanceOf(plugin, f.options);
        const ctx = testContext({ fetch: f.fetch ?? fakeFetch({ "*": () => new Response("down", { status: 503 }) }), store: new MemoryPluginStore(f.store) });
        const now = ctx.clock.now();
        const pull =
          plugin.domain === "calendar"
            ? plugin.createCalendarSource!(instance, ctx).fetchEvents({ from: now, to: new Date(now.getTime() + 86_400_000) })
            : plugin.createSource!(instance, ctx).fetchItems?.();
        const err = await Promise.resolve(pull).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(err, "the pull rejects").toBeInstanceOf(Error);
        for (const s of f.secrets ?? []) expect((err as Error).message).not.toContain(s);
      });
    }

    if (plugin.setup) {
      it("reports its status and mounts its routes", async () => {
        const c = spec.cases[0]!;
        const instance = instanceOf(plugin, c.options);
        const ctx = testContext({ store: new MemoryPluginStore(c.store) });
        const status = await plugin.setup!.status(instance, ctx);
        expect(typeof status.connected).toBe("boolean");
        const routes: string[] = [];
        const router = new Proxy({} as Parameters<NonNullable<typeof plugin.setup>["routes"]>[0], {
          get: (_t, method: string) => (path: string) => routes.push(`${method.toUpperCase()} ${path}`),
        });
        plugin.setup!.routes(router, instance, ctx, (_req, _res, next) => next(), (...scopes) => {
          expect(scopes.length, "requireScope is called with at least one scope").toBeGreaterThan(0);
          return (_req, _res, next) => next();
        });
        for (const r of routes) expect(r).toMatch(/^(GET|POST|PUT|DELETE|USE) \//);
      });
    }
  });
}
