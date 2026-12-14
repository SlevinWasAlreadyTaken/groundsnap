/** Composition root: the only place that knows every concrete adapter. */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { GroundSnapOAuthProvider } from "./auth/provider.js";
import { OwnerPassword, SessionSigner } from "./auth/secrets.js";
import { buildSources } from "./adapters/sources/registry.js";
import { SqliteAuthStore } from "./adapters/storage/sqlite-auth-store.js";
import { openDatabase, SqliteAuditLog, SqliteEventRepository } from "./adapters/storage/sqlite.js";
import { loadConfig } from "./config.js";
import { CalendarService } from "./core/calendar-service.js";
import { systemClock } from "./core/ports.js";
import { SyncService } from "./core/sync-service.js";
import { AgendaTodayWidget, WidgetRegistry } from "./core/widgets.js";
import { createApp, makeConsentRenderer } from "./interfaces/http/app.js";

const config = loadConfig();
mkdirSync(dirname(config.databasePath), { recursive: true });
const db = openDatabase(config.databasePath);

const clock = systemClock;
const events = new SqliteEventRepository(db);
const audit = new SqliteAuditLog(db);
const sources = buildSources(config.sources);
const sync = new SyncService(sources, events, clock);
const calendar = new CalendarService(events, clock);
const widgets = new WidgetRegistry([
  new AgendaTodayWidget(calendar, sources.map((s) => s.descriptor), clock),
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

await runSync();
setInterval(() => void runSync(), config.syncIntervalMinutes * 60_000);

const app = createApp({
  calendar,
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
app.listen(config.port, () => console.log(`listening on :${config.port} as ${config.publicUrl.origin}`));
