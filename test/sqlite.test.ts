import { describe, expect, it } from "vitest";
import { openDatabase, SqliteAuditLog, SqliteEventRepository } from "../src/adapters/storage/sqlite.js";
import type { CalendarEvent } from "../src/core/model.js";

const ev = (title: string, startIso: string, sourceId = "a"): CalendarEvent => ({
  sourceId,
  uid: title,
  title,
  start: new Date(startIso),
  end: new Date(new Date(startIso).getTime() + 3_600_000),
  allDay: false,
});

describe("sqlite storage", () => {
  it("replaces a source's events inside the window only", async () => {
    const repo = new SqliteEventRepository(openDatabase(":memory:"));
    const window = { from: new Date("2026-12-14T00:00:00Z"), to: new Date("2026-12-15T00:00:00Z") };
    await repo.replaceSourceEvents("a", window, [ev("old", "2026-12-14T09:00:00Z")]);
    await repo.replaceSourceEvents("b", window, [ev("other", "2026-12-14T10:00:00Z", "b")]);
    await repo.replaceSourceEvents("a", window, [ev("new", "2026-12-14T11:00:00Z")]);
    const titles = (await repo.findOverlapping(window)).map((e) => e.title);
    expect(titles).toEqual(["other", "new"]);
  });

  it("stores audit entries newest first", async () => {
    const audit = new SqliteAuditLog(openDatabase(":memory:"));
    await audit.record({ at: new Date(1), clientId: "c", action: "one" });
    await audit.record({ at: new Date(2), clientId: "c", action: "two", detail: { id: "x" } });
    expect((await audit.recent(10)).map((e) => e.action)).toEqual(["two", "one"]);
  });
});
