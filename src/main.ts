/** Composition root: the only place that knows every concrete adapter. */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DevTokenGuard } from "./adapters/auth/access-guard.js";
import { buildSources } from "./adapters/sources/registry.js";
import { openDatabase, SqliteAuditLog, SqliteEventRepository } from "./adapters/storage/sqlite.js";
import { loadConfig } from "./config.js";
import { CalendarService } from "./core/calendar-service.js";
import { systemClock } from "./core/ports.js";
import { SyncService } from "./core/sync-service.js";
import { AgendaTodayWidget, WidgetRegistry } from "./core/widgets.js";
import { createHttpServer } from "./interfaces/http/server.js";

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

async function runSync() {
  for (const r of await sync.syncAll()) {
    console.log(r.ok ? `sync ${r.sourceId}: ${r.count} events` : `sync ${r.sourceId} FAILED: ${r.error}`);
  }
}

await runSync();
setInterval(() => void runSync(), config.syncIntervalMinutes * 60_000);

createHttpServer({ calendar, widgets, audit, clock }, new DevTokenGuard(config.devToken)).listen(config.port, () =>
  console.log(`listening on :${config.port}`),
);
