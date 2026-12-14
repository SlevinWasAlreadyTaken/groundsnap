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

describe("SqliteAuthStore", () => {
  it("stores clients and hashed tokens, consumes codes once, and revokes by family and client", async () => {
    const { SqliteAuthStore } = await import("../src/adapters/storage/sqlite-auth-store.js");
    const store = new SqliteAuthStore(openDatabase(":memory:"));
    const at = new Date("2026-12-15T08:00:00Z");
    await store.saveClient({ info: { client_id: "c1", redirect_uris: ["https://x.example/cb"] }, createdAt: at, revokedAt: null });
    expect((await store.getClient("c1"))?.info.redirect_uris).toEqual(["https://x.example/cb"]);

    await store.saveCode({
      hash: "h", clientId: "c1", codeChallenge: "ch", redirectUri: "https://x.example/cb",
      scopes: ["calendar:read"], resource: "https://s/mcp", familyId: "f1", expiresAt: at, usedAt: null,
    });
    expect(await store.consumeCode("h", at)).toBe(true);
    expect(await store.consumeCode("h", at)).toBe(false);

    const token = (hash: string, kind: "access" | "refresh" | "device", familyId: string, clientId = "c1") => ({
      hash, kind, clientId, scopes: ["calendar:read" as const], resource: "https://s/mcp", familyId,
      createdAt: at, expiresAt: null, revokedAt: null, label: kind === "device" ? "Phone" : null, lastUsedAt: null,
    });
    await store.saveToken(token("a1", "access", "f1"));
    await store.saveToken(token("r1", "refresh", "f1"));
    await store.saveToken(token("a2", "access", "f2"));
    await store.saveToken(token("d1", "device", "d", "device:x"));

    await store.revokeFamily("f1", at);
    expect((await store.getToken("a1"))?.revokedAt).toEqual(at);
    expect((await store.getToken("r1"))?.revokedAt).toEqual(at);
    expect((await store.getToken("a2"))?.revokedAt).toBeNull();

    await store.revokeClientTokens("device:x", at);
    expect((await store.listDeviceTokens()).map((t) => [t.label, t.revokedAt])).toEqual([["Phone", at]]);
  });
});
