/**
 * iCloud Photos for GroundSnap: "on this day", photos taken on today's date in earlier years.
 *
 * An external plugin: it is not part of the server's code. It implements the plugin contract
 * (src/plugins/types.ts) and nothing else from the server, and the server loads it from the
 * "plugins" list in config/sources.json. Node runs this TypeScript file directly (type stripping,
 * Node 22.18 or later), so it needs no build step.
 *
 * Apple has no public iCloud Photos API. The download is done by icloudpd
 * (https://github.com/icloud-photos-downloader/icloud_photos_downloader), which signs in like
 * icloud.com and mirrors the library into a folder. It runs in its own container next to GroundSnap;
 * this plugin only reads that folder. GroundSnap never sees the Apple ID password, and the fragile
 * part (Apple's sign-in, renewing 2FA) stays in a tool maintained by others.
 *
 * icloudpd's default folder structure is <directory>/YYYY/MM/DD/<file>, from each photo's creation
 * date in icloudpd's TZ. A sync reads only the folders for today's month and day, one per earlier year,
 * so it stays cheap however large the library is.
 *
 * Images are served by GET /plugins/<feed id>/photo with a signed link that expires, because widgets
 * load images by plain URL and cannot send a token. Only photo files under the folder can be served.
 *
 * Options:
 *   directory: the folder icloudpd writes to, as GroundSnap sees it (default "/photos").
 *   perYear:   photos kept per earlier year (default 6).
 *   max:       photos kept in all (default 30).
 *   linkHours: how long an image link stays valid (default 48; each hourly sync makes new ones).
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readdir, realpath, stat } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { z } from "zod";
import type { FeedItem } from "../../src/core/feeds.js";
import type { WidgetProvider, WidgetSnapshot } from "../../src/core/widgets.js";
import type { GroundSnapPlugin, PluginContext } from "../../src/plugins/types.js";

const PLUGIN_ID = "icloud-photos";
/** Feed domain, which decides the scope that reads it: photos are personal media, read with media:read. */
const DOMAIN = "media";

const options = z.object({
  directory: z.string().min(1).default("/photos"),
  perYear: z.number().int().min(1).max(50).default(6),
  max: z.number().int().min(1).max(200).default(30),
  linkHours: z.number().int().min(1).max(24 * 30).default(48),
});
type Options = z.infer<typeof options>;

const TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".webp": "image/webp",
  ".gif": "image/gif",
};
/** HEIC opens on Apple devices but not in most browsers or widgets: prefer a JPEG of the same photo. */
const RANK: Record<string, number> = { ".jpg": 0, ".jpeg": 0, ".png": 1, ".webp": 1, ".gif": 2, ".heic": 3, ".heif": 3 };

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Same photo in several files (IMG_1234.HEIC and IMG_1234-medium.JPG, or a JPEG next to a HEIC):
 * one key per photo, so it shows once.
 */
export function photoKey(file: string): string {
  const stem = file.slice(0, file.length - extname(file).length);
  return stem.replace(/-(medium|thumb|adjusted|alternative)$/i, "").toLowerCase();
}

export interface FoundPhoto {
  /** Path inside the photo folder, with "/" separators: "2019/12/18/IMG_1234.JPG". */
  path: string;
  year: number;
  takenAt: Date;
}

/** Photos taken on `day`'s month and day in years before it, newest year first. */
export async function findOnThisDay(root: string, day: Date, opts: { perYear: number; max: number }): Promise<FoundPhoto[]> {
  const month = pad(day.getMonth() + 1);
  const date = pad(day.getDate());
  let years: number[];
  try {
    years = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && /^\d{4}$/.test(e.name))
      .map((e) => Number(e.name))
      .filter((y) => y < day.getFullYear())
      .sort((a, b) => b - a);
  } catch (err) {
    // The folder's path is not a secret; the system's full message is not needed.
    const code = (err as NodeJS.ErrnoException).code ?? "error";
    throw new Error(`photo folder ${root} cannot be read (${code}): is icloudpd's folder mounted there?`);
  }

  const out: FoundPhoto[] = [];
  for (const year of years) {
    if (out.length >= opts.max) break;
    const folder = join(root, String(year), month, date);
    let files: string[];
    try {
      files = (await readdir(folder, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
    } catch {
      continue; // no photo that day that year
    }
    const best = new Map<string, string>();
    for (const file of files.sort()) {
      const ext = extname(file).toLowerCase();
      if (!(ext in TYPES) || file.startsWith(".")) continue; // videos, Live Photo .MOV, hidden files
      const key = photoKey(file);
      const current = best.get(key);
      if (!current || RANK[ext]! < RANK[extname(current).toLowerCase()]!) best.set(key, file);
    }
    const picked = [...best.values()].sort().slice(0, Math.min(opts.perYear, opts.max - out.length));
    for (const file of picked) {
      // icloudpd sets a file's modification time to the photo's creation time. If the file was
      // touched since, its date no longer matches the folder: use noon of the folder's date.
      let takenAt = new Date(year, day.getMonth(), day.getDate(), 12);
      try {
        const m = (await stat(join(folder, file))).mtime;
        if (m.getFullYear() === year && m.getMonth() === day.getMonth() && m.getDate() === day.getDate()) takenAt = m;
      } catch {
        /* keep noon */
      }
      out.push({ path: `${year}/${month}/${date}/${file}`, year, takenAt });
    }
  }
  return out;
}

// ---- Signed image links ------------------------------------------------------------------

const KEY = "link-signing-key";

/** A random key per feed, made on first use and kept in the plugin store. */
async function signingKey(ctx: PluginContext): Promise<string> {
  let key = await ctx.store.get(KEY);
  if (!key) {
    key = randomBytes(32).toString("base64url");
    await ctx.store.set(KEY, key);
  }
  return key;
}

export const signPhoto = (key: string, path: string, exp: number) =>
  createHmac("sha256", key).update(`${path}\n${exp}`).digest("base64url");

export function photoLink(publicUrl: URL, feedId: string, key: string, path: string, exp: number): string {
  const url = new URL(`/plugins/${encodeURIComponent(feedId)}/photo`, publicUrl);
  url.searchParams.set("p", path);
  url.searchParams.set("exp", String(exp));
  url.searchParams.set("sig", signPhoto(key, path, exp));
  return url.href;
}

function sameSignature(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Resolves a requested path to a photo file under root, or undefined: no "..", no links out. */
export async function safePhotoFile(root: string, path: string): Promise<string | undefined> {
  if (!/^\d{4}\/\d{2}\/\d{2}\/[^/\\]+$/.test(path) || path.includes("..") || !(extname(path).toLowerCase() in TYPES)) return undefined;
  try {
    const realRoot = await realpath(root);
    const file = await realpath(join(realRoot, ...path.split("/")));
    const rel = relative(realRoot, file);
    if (rel === "" || rel.startsWith("..") || rel.startsWith(sep)) return undefined;
    return (await stat(file)).isFile() ? file : undefined;
  } catch {
    return undefined;
  }
}

const yearsAgo = (n: number) => (n === 1 ? "1 year ago" : `${n} years ago`);

const plugin: GroundSnapPlugin<Options> = {
  apiVersion: 1,
  id: PLUGIN_ID,
  name: "iCloud Photos",
  description: "Photos taken on this day in earlier years, from a copy of iCloud Photos kept up to date by icloudpd.",
  domain: DOMAIN,
  defaultRefreshMinutes: 60,
  options,

  createSource(instance, ctx) {
    return {
      descriptor: {
        id: instance.id,
        label: instance.label,
        plugin: PLUGIN_ID,
        domain: DOMAIN,
        refreshMinutes: instance.refreshMinutes,
        ...(instance.color ? { color: instance.color } : {}),
      },
      async fetchItems(): Promise<FeedItem[]> {
        const now = ctx.clock.now();
        const { directory, perYear, max, linkHours } = instance.options;
        const photos = await findOnThisDay(directory, now, { perYear, max });
        const key = await signingKey(ctx);
        const exp = Math.floor(now.getTime() / 1000) + linkHours * 3600;
        return photos.map((p) => {
          const ago = now.getFullYear() - p.year;
          return {
            id: p.path,
            kind: "photo",
            title: yearsAgo(ago),
            subtitle: p.takenAt.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }),
            imageUrl: photoLink(ctx.publicUrl, instance.id, key, p.path, exp),
            publishedAt: p.takenAt,
            sensitive: true,
            data: { year: p.year, years_ago: ago, file: p.path.split("/").pop() },
          };
        });
      },
    };
  },

  setup: {
    async status(instance) {
      const dir = instance.options.directory;
      try {
        const years = (await readdir(dir)).filter((n) => /^\d{4}$/.test(n));
        return years.length > 0
          ? { connected: true, detail: `${years.length} years of photos in ${dir}` }
          : { connected: false, detail: `No photos in ${dir} yet: is icloudpd signed in and running?` };
      } catch {
        return { connected: false, detail: `${dir} cannot be read: mount icloudpd's folder there` };
      }
    },

    routes(router, instance, ctx, requireOwner) {
      // The admin page links "connect": there is nothing to connect here, so say where sign-in happens.
      router.get("/connect", requireOwner, (_req, res) => {
        res
          .type("text/plain")
          .send(
            "iCloud Photos is signed in by icloudpd, not by GroundSnap.\n" +
              "Start it with `docker compose --profile photos up -d`, then type your Apple ID password and 2FA code at http://127.0.0.1:8081 on the server.\n" +
              "Guide: docs/setup/icloud-photos.md\n",
          );
      });

      // Public on purpose: the link is the permission (one file, signed, expiring).
      router.get("/photo", async (req, res, next) => {
        try {
          const path = typeof req.query.p === "string" ? req.query.p : "";
          const exp = Number(typeof req.query.exp === "string" ? req.query.exp : Number.NaN);
          const sig = typeof req.query.sig === "string" ? req.query.sig : "";
          const nowS = Math.floor(ctx.clock.now().getTime() / 1000);
          const key = await signingKey(ctx);
          if (!path || !Number.isInteger(exp) || exp < nowS || !sameSignature(sig, signPhoto(key, path, exp))) {
            res.status(403).json({ error: "This photo link is invalid or has expired" });
            return;
          }
          const file = await safePhotoFile(instance.options.directory, path);
          if (!file) {
            res.status(404).json({ error: "Photo not found" });
            return;
          }
          res.setHeader("Content-Type", TYPES[extname(file).toLowerCase()]!);
          res.setHeader("Cache-Control", "private, max-age=3600");
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.sendFile(file, (err) => {
            if (err && !res.headersSent) next(err);
          });
        } catch (err) {
          next(err);
        }
      });
    },
  },

  createWidgets({ feeds, clock, instances }) {
    if (instances.length === 0) return [];
    const sourceIds = instances.map((i) => i.id);
    const widget: WidgetProvider = {
      descriptor: {
        id: "photos-on-this-day",
        title: "On this day",
        blocks: [{ type: "list", field: "photos", priority: 1, sensitive: true, max: { small: 1, medium: 3, large: 8 } }],
        actions: [{ name: "refresh", kind: "read" }],
        refresh_minutes: 60,
      },
      async snapshot(): Promise<WidgetSnapshot> {
        const now = clock.now();
        // A sync keeps only today's photos; newest year first.
        const items = await feeds.query({ sourceIds, kinds: ["photo"], limit: 50 });
        const fresh = await feeds.freshness();
        return {
          widget_id: "photos-on-this-day",
          generated_at: now.toISOString(),
          next_refresh_at: new Date(now.getTime() + 60 * 60_000).toISOString(),
          data: {
            date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
            photos: items.map((i) => ({
              image_url: i.imageUrl ?? null,
              title: i.title,
              taken_at: i.publishedAt?.toISOString() ?? null,
              year: i.data?.year ?? null,
              years_ago: i.data?.years_ago ?? null,
            })),
            sources: Object.fromEntries(sourceIds.map((id) => [id, fresh[id] ?? null])),
          },
        };
      },
    };
    return [widget];
  },
};

export default plugin;
