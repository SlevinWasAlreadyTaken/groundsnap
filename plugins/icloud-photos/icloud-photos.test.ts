import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import { FeedService } from "@groundsnap/core";
import { MemoryFeedRepository, MemoryPluginStore, testContext } from "@groundsnap/plugin-api/testing";
import plugin, { findOnThisDay, photoKey, safePhotoFile } from "./index.js";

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

  describe("served over HTTP", () => {
    let server: Server;
    let base: string;
    let imageUrl = "";

    beforeAll(async () => {
      server = createServer();
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const { port } = server.address() as { port: number };
      base = `http://127.0.0.1:${port}`;
      const ctx = testContext({ now: NOW, store: new MemoryPluginStore(), publicUrl: base });
      const instance = { id: "photos", label: "Photos", refreshMinutes: 60, options: plugin.options.parse({ directory: root }) };
      const source = plugin.createSource!(instance, ctx);
      const feeds = new FeedService([source], new MemoryFeedRepository(), ctx.clock);
      const router = express.Router();
      const deny: express.RequestHandler = (_req, res) => void res.status(401).end();
      // Stands in for the server's guard: admits "Bearer ok" when asked for a photo scope.
      const requireScope = (...scopes: string[]): express.RequestHandler => {
        expect(scopes).toEqual(["media:read", "widgets:read"]);
        return (req, res, next) => (req.headers.authorization === "Bearer ok" ? next() : void res.status(401).end());
      };
      plugin.setup!.routes(router, instance, ctx, deny, requireScope);
      const app = express();
      app.use("/plugins/photos", router);
      server.on("request", app);
      expect(await plugin.setup!.status(instance, ctx)).toMatchObject({ connected: true });
      const [result] = await feeds.syncDue(true);
      expect(result).toMatchObject({ ok: true, count: 5 });
      const [widget] = plugin.createWidgets!({ feeds, clock: ctx.clock, instances: [source.descriptor] });
      const snap = await widget!.snapshot();
      expect(snap.widget_id).toBe("photos-on-this-day");
      const photos = (snap.data as { photos: { image_url: string; title: string; year: number }[] }).photos;
      expect(photos.map((p) => p.year)).toEqual([2023, 2023, 2023, 2021, 2019]);
      expect(photos.at(-1)!.title).toBe("7 years ago");
      imageUrl = photos[1]!.image_url;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    it("links each photo to the guarded route", () => {
      expect(imageUrl).toBe(`${base}/plugins/photos/photo/2023/12/18/IMG_0201.JPG`);
    });

    it("serves a photo only through the guard", async () => {
      expect((await fetch(imageUrl)).status).toBe(401);
      const res = await fetch(imageUrl, { headers: { authorization: "Bearer ok" } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/jpeg");
      expect(await res.text()).toBe("fake image 2023/12/18/IMG_0201.JPG");
    });

    it("answers 404 for a file outside the photo folder or not a photo", async () => {
      const auth = { headers: { authorization: "Bearer ok" } };
      expect((await fetch(`${base}/plugins/photos/photo/2019/12/18/IMG_0002.MOV`, auth)).status).toBe(404);
      expect((await fetch(`${base}/plugins/photos/photo/2020/01/01/link.jpg`, auth)).status).toBe(404);
      expect((await fetch(`${base}/plugins/photos/photo/2019/12/18/%2E%2E%2F%2E%2E%2Fsecret.jpg`, auth)).status).toBe(404);
    });

    it("mounts no photo route on a server that cannot guard it", () => {
      const routes: string[] = [];
      const router = { get: (path: string) => void routes.push(path) } as unknown as express.Router;
      const instance = { id: "photos", label: "Photos", refreshMinutes: 60, options: plugin.options.parse({ directory: root }) };
      plugin.setup!.routes(router, instance, testContext(), (_req, _res, next) => next());
      expect(routes).toEqual(["/connect"]);
    });

    it("keeps the sign-in note for the owner", async () => {
      expect((await fetch(`${base}/plugins/photos/connect`)).status).toBe(401);
    });
  });

});
