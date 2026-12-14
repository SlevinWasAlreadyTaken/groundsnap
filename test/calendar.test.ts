import { describe, expect, it } from "vitest";
import { InMemoryEventRepository } from "../src/adapters/storage/memory.js";
import { CalendarService } from "../src/core/calendar-service.js";
import type { CalendarSource } from "../src/core/ports.js";
import { SyncService } from "../src/core/sync-service.js";
import { fixedClock, fixtureSource } from "./helpers.js";

async function setup(nowIso: string, extra: CalendarSource[] = []) {
  const clock = fixedClock(nowIso);
  const repo = new InMemoryEventRepository();
  const sources = [fixtureSource("proton", "proton.ics"), fixtureSource("gmail", "gmail.ics"), ...extra];
  const results = await new SyncService(sources, repo, clock).syncAll();
  return { results, calendar: new CalendarService(repo, clock) };
}

const week = { from: new Date("2026-12-14T00:00:00Z"), to: new Date("2026-12-21T00:00:00Z") };

describe("calendar hub", () => {
  it("merges the same meeting from two calendars into one event", async () => {
    const { calendar } = await setup("2026-12-14T08:00:00Z");
    const syncs = (await calendar.listEvents(week)).filter((e) => e.title === "Team sync");
    expect(syncs).toHaveLength(1);
    expect(syncs[0]!.sources.sort()).toEqual(["gmail", "proton"]);
  });

  it("expands recurring events and drops cancelled ones", async () => {
    const { calendar } = await setup("2026-12-14T08:00:00Z");
    const titles = (await calendar.listEvents(week)).map((e) => e.title);
    expect(titles.filter((t) => t === "Run")).toHaveLength(1); // weekly, only one in this window
    expect(titles).not.toContain("Cancelled lunch");
    expect(titles).toContain("Holiday");
  });

  it('reports a running event as "now" and skips all-day events', async () => {
    const { calendar } = await setup("2026-12-15T09:30:00Z");
    expect(await calendar.nextEvent()).toMatchObject({ state: "now", event: { title: "Team sync" } });
    const later = await setup("2026-12-15T10:30:00Z");
    expect(await later.calendar.nextEvent()).toMatchObject({ state: "next", event: { title: "Run" } });
  });

  it("keeps syncing other sources when one fails", async () => {
    const broken: CalendarSource = {
      descriptor: { id: "broken", label: "Broken" },
      fetchEvents: async () => {
        throw new Error("HTTP 500");
      },
    };
    const { results, calendar } = await setup("2026-12-14T08:00:00Z", [broken]);
    expect(results.find((r) => r.sourceId === "broken")).toMatchObject({ ok: false, error: "HTTP 500" });
    expect((await calendar.listEvents(week)).length).toBeGreaterThan(0);
  });
});
