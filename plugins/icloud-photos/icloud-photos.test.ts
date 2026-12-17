import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryFeedRepository } from "../../src/adapters/storage/feeds.js";
import { InMemoryPluginStore } from "../../src/adapters/storage/plugin-store.js";
import { FeedService } from "../../src/core/feeds.js";
import { buildFeeds, loadPlugins } from "../../src/plugins/host.js";
import { fixedClock } from "../../test/helpers.js";
import plugin, { findOnThisDay, photoKey, safePhotoFile } from "./index.js";
import express from "express";

// Local noon on 18 December 2026: the tests run in any time zone.
const NOW = new Date(2026, 11, 18, 12).toISOString();

/** A folder laid out like icloudpd's default (YYYY/MM/DD), built in a temporary directory. */
function photoLibrary(): string {
  const root = mkdtempSync(join(tmpdir(), "icloudpd-"));
  const put = (path: string, taken?: Date) => {
    const file = join(root, ...path.split("/"));
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, `fake image ${path}`);
    if (taken) utimesSync(file, taken, taken);
  };
  put("2019/12/18/IMG_0001.HEIC", new Date(2019, 11, 18, 9, 30));
  put("2019/12/18/IMG_0001-medium.JPG", new Date(2019, 11, 18, 9, 30)); // same photo, smaller JPEG
  put("2019/12/18/IMG_0002.MOV"); // a Live Photo's video: skipped
  put("2021/12/18/IMG_0100.JPG"); // touched since: falls back to noon
  put("2021/12/17/IMG_0099.JPG"); // the day before: skipped
  put("2023/12/18/.hidden.jpg"); // hidden: skipped
  put("2023/12/18/IMG_0200.PNG");
  put("2023/12/18/IMG_0201.JPG");
  put("2023/12/18/IMG_0202.JPG");
  put("2026/12/18/IMG_0300.JPG"); // this year: not a memory yet
  mkdirSync(join(root, "notes"));
  return root;
}

describe("iCloud Photos plugin (external)", () => {
  const root = photoLibrary();

  it("finds photos taken on today's date in earlier years, newest year first", async () => {
    const found = await findOnThisDay(root, new Date(NOW), { perYear: 6, max: 30 });
    expect(found.map((p) => p.path)).toEqual([
      "2023/12/18/IMG_0200.PNG",
      "2023/12/18/IMG_0201.JPG",
      "2023/12/18/IMG_0202.JPG",
      "2021/12/18/IMG_0100.JPG",
      "2019/12/18/IMG_0001-medium.JPG",
    ]);
    expect(found.at(-1)!.takenAt.getHours()).toBe(9);
    expect(found[3]!.takenAt.getHours()).toBe(12);
  });

  it("caps photos per year and in all", async () => {
    const found = await findOnThisDay(root, new Date(NOW), { perYear: 2, max: 3 });
    expect(found.map((p) => p.path)).toEqual(["2023/12/18/IMG_0200.PNG", "2023/12/18/IMG_0201.JPG", "2021/12/18/IMG_0100.JPG"]);
  });

  it("treats sizes and formats of one photo as one", () => {
    expect(photoKey("IMG_0001.HEIC")).toBe(photoKey("IMG_0001-medium.JPG"));
    expect(photoKey("IMG_0001.HEIC")).not.toBe(photoKey("IMG_0002.HEIC"));
  });

  it("says which folder is missing, without the system's message", async () => {
    await expect(findOnThisDay(join(root, "nope"), new Date(NOW), { perYear: 1, max: 1 })).rejects.toThrow(/cannot be read \(ENOENT\)/);
  });

  it("serves only photo files inside the folder", async () => {
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    writeFileSync(join(outside, "secret.jpg"), "x");
    mkdirSync(join(root, "2020", "01", "01"), { recursive: true });
    symlinkSync(join(outside, "secret.jpg"), join(root, "2020", "01", "01", "link.jpg"));
    expect(await safePhotoFile(root, "2023/12/18/IMG_0201.JPG")).toBeTruthy();
    expect(await safePhotoFile(root, "2020/01/01/link.jpg")).toBeUndefined();
    expect(await safePhotoFile(root, "../etc/passwd")).toBeUndefined();
    expect(await safePhotoFile(root, "2019/12/18/IMG_0002.MOV")).toBeUndefined();
    expect(await safePhotoFile(root, "2019/12/18/../../../x.jpg")).toBeUndefined();
  });

  describe("loaded through the plugin host, served over HTTP", () => {
    let server: Server;
    let base: string;
    let feeds: FeedService;
    const clock = fixedClock(NOW);

    beforeAll(async () => {
      const plugins = await loadPlugins([new URL("./index.ts", import.meta.url).pathname]);
      expect(plugins.at(-1)!.id).toBe("icloud-photos");
      server = createServer();
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const { port } = server.address() as { port: number };
      base = `http://127.0.0.1:${port}`;
      const stores = new Map<string, InMemoryPluginStore>();
      const built = buildFeeds(
        [{ id: "photos", label: "Photos", plugin: "icloud-photos", options: { directory: root } }],
        plugins,
        {
          clock,
          fetch: (() => Promise.reject(new Error("no network"))) as typeof fetch,
          publicUrl: new URL(base),
          storeFor: (id) => stores.get(id) ?? stores.set(id, new InMemoryPluginStore()).get(id)!,
          log: () => {},
        },
      );
      feeds = new FeedService(built.sources, new InMemoryFeedRepository(), clock);
      const app = express();
      const deny: express.RequestHandler = (_req, res) => void res.status(401).end();
      for (const m of built.mounts) app.use(`/plugins/${m.instanceId}`, m.router(deny));
      server.on("request", app);
      expect(await built.mounts[0]!.status()).toMatchObject({ connected: true });
      const [result] = await feeds.syncDue(true);
      expect(result).toMatchObject({ ok: true, count: 5 });
      const [widget] = built.widgets(feeds);
      const snap = await widget!.snapshot();
      expect(snap.widget_id).toBe("photos-on-this-day");
      const photos = (snap.data as { photos: { image_url: string; title: string; year: number }[] }).photos;
      expect(photos.map((p) => p.year)).toEqual([2023, 2023, 2023, 2021, 2019]);
      expect(photos.at(-1)!.title).toBe("7 years ago");
      imageUrl = photos[1]!.image_url;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));
    let imageUrl = "";

    it("serves a photo by its signed link, with no token", async () => {
      const res = await fetch(imageUrl);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/jpeg");
      expect(await res.text()).toBe("fake image 2023/12/18/IMG_0201.JPG");
    });

    it("refuses a link whose path or expiry was changed", async () => {
      const other = new URL(imageUrl);
      other.searchParams.set("p", "2023/12/18/IMG_0202.JPG");
      expect((await fetch(other)).status).toBe(403);
      const later = new URL(imageUrl);
      later.searchParams.set("exp", String(Number(later.searchParams.get("exp")) + 1));
      expect((await fetch(later)).status).toBe(403);
      expect((await fetch(`${base}/plugins/photos/photo?p=2023/12/18/IMG_0201.JPG`)).status).toBe(403);
    });

    it("keeps the sign-in note for the owner", async () => {
      expect((await fetch(`${base}/plugins/photos/connect`)).status).toBe(401);
    });
  });

  it("depends only on the plugin contract", () => {
    expect(plugin).toMatchObject({ apiVersion: 1, id: "icloud-photos", domain: "media" });
  });
});
