/** Composition root: the only place that knows every concrete adapter. */
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { GroundSnapOAuthProvider } from "./auth/provider.js";
import { OwnerPassword, SessionSigner } from "./auth/secrets.js";
import { buildSources } from "./adapters/sources/registry.js";
import { SqliteAuthStore } from "./adapters/storage/sqlite-auth-store.js";
import { SqliteFeedRepository } from "./adapters/storage/feeds.js";
import { SqlitePluginStore } from "./adapters/storage/plugin-store.js";
import { openDatabase, SqliteAuditLog, SqliteEventRepository } from "./adapters/storage/sqlite.js";
import { loadConfig } from "./config.js";
import { CalendarService } from "@groundsnap/core";
import { FeedService } from "@groundsnap/core";
import { systemClock } from "@groundsnap/core";
import { SyncService } from "@groundsnap/core";
import { AgendaTodayWidget, WidgetRegistry } from "@groundsnap/core";
import { createApp, makeConsentRenderer } from "./interfaces/http/app.js";
import { markTailnet } from "./interfaces/http/bearer.js";
import { buildFeeds, loadPlugins } from "./plugins/host.js";

const config = loadConfig();
mkdirSync(dirname(config.databasePath), { recursive: true });
const db = openDatabase(config.databasePath);

const clock = systemClock;
const events = new SqliteEventRepository(db);
const audit = new SqliteAuditLog(db);
const plugins = await loadPlugins(config.plugins);
const built = buildFeeds(
  config.feeds,
  plugins,
  { clock, fetch: globalThis.fetch, publicUrl: config.publicUrl, storeFor: (id) => new SqlitePluginStore(db, id) },
  config.calendarPlugins,
);
// iCal calendars and plugin calendars (Google Calendar API...) are synced and merged together.
const sources = [...buildSources(config.sources), ...built.calendars];
const sync = new SyncService(sources, events, clock);
const calendar = new CalendarService(events, clock);

const feeds = new FeedService(built.sources, new SqliteFeedRepository(db), clock);
const widgets = new WidgetRegistry([
  new AgendaTodayWidget(calendar, sources.map((s) => s.descriptor), clock),
  ...built.widgets(feeds),
]);

const sessions = new SessionSigner();
const authStore = new SqliteAuthStore(db);
const provider = new GroundSnapOAuthProvider(authStore, clock, {
  resource: new URL("/mcp", config.publicUrl).href,
  resourceAliases: [config.publicUrl.origin],
  renderConsent: makeConsentRenderer(sessions, () => clock.now()),
});

async function runSync() {
  for (const r of await sync.syncAll()) {
    console.log(r.ok ? `sync ${r.sourceId}: ${r.count} events` : `sync ${r.sourceId} FAILED: ${r.error}`);
  }
}

/** Each feed has its own refresh interval; this checks every minute which ones are due. */
async function runFeedSync() {
  for (const r of await feeds.syncDue()) {
    if (r.skipped) continue;
    console.log(r.ok ? `feed ${r.sourceId}: ${r.count} items` : `feed ${r.sourceId} FAILED: ${r.error}`);
  }
}

await runSync();
await runFeedSync();
setInterval(() => void runSync(), config.syncIntervalMinutes * 60_000);
setInterval(() => void runFeedSync(), 60_000);

const app = createApp({
  calendar,
  feeds,
  plugins: built.mounts,
  webhooks: built.webhooks,
  sync,
  calendarSources: [
    ...config.sources.map((c) => ({ id: c.id, label: c.label, kind: c.kind })),
    ...config.calendarPlugins.map((c) => ({ id: c.id, label: c.label, kind: c.plugin })),
  ],
  widgets,
  audit,
  clock,
  provider,
  authStore,
  owner: new OwnerPassword(config.ownerPassword),
  sessions,
  publicUrl: config.publicUrl,
  ...(config.trustProxy !== undefined ? { trustProxy: config.trustProxy } : {}),
});
createServer(app).listen(config.port, () => console.log(`listening on :${config.port} as ${config.publicUrl.origin}`));
if (config.tailnetPort !== undefined) {
  // Tailscale Serve only: requests here may be identified by their Tailscale login (see bearer.ts).
  createServer((req, res) => {
    markTailnet(req);
    app(req, res);
  }).listen(config.tailnetPort, () => console.log(`tailnet listener on :${config.tailnetPort} (for Tailscale Serve only)`));
}
