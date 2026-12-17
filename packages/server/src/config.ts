import { readFileSync } from "node:fs";
import { z } from "zod";

const sourceSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  label: z.string().min(1),
  kind: z.literal("ics"),
  /** Secret: iCal feed URL. Write "env:VAR_NAME" to read it from the environment. */
  url: z.string().min(1),
  color: z.string().optional(),
});

/** A calendar from a calendar plugin (e.g. Google Calendar API), listed with the iCal sources. */
const pluginSourceSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  label: z.string().min(1),
  plugin: z.string().regex(/^[a-z0-9-]+$/),
  color: z.string().optional(),
  options: z.record(z.string(), z.unknown()).default({}),
  webhookSecret: z.string().min(1).optional(),
});

const feedSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  label: z.string().min(1),
  /** Plugin id, e.g. "youtube", "anilist", "spotify". */
  plugin: z.string().regex(/^[a-z0-9-]+$/),
  color: z.string().optional(),
  refreshMinutes: z.number().int().min(1).optional(),
  /** Plugin options. Any string "env:VAR_NAME" is read from the environment. */
  options: z.record(z.string(), z.unknown()).default({}),
  /** Secret for the feed's webhook at POST /hooks/<id>. Write "env:VAR_NAME". */
  webhookSecret: z.string().min(1).optional(),
});

const fileSchema = z.object({
  sources: z.array(z.union([sourceSchema, pluginSourceSchema])).default([]),
  feeds: z.array(feedSchema).default([]),
  /** Extra plugin modules (paths or package names). They run with the server's rights. */
  plugins: z.array(z.string().min(1)).default([]),
});

export type SourceConfig = z.infer<typeof sourceSchema>;
export type FeedConfig = z.infer<typeof feedSchema>;

export interface AppConfig {
  port: number;
  databasePath: string;
  syncIntervalMinutes: number;
  /** Public origin clients use to reach the server, e.g. https://home.example (http only for localhost). */
  publicUrl: URL;
  /** The owner signs in with this on the consent and admin pages. Never stored, only hashed in memory. */
  ownerPassword: string;
  /** Express "trust proxy" value when behind a tunnel or reverse proxy (e.g. "loopback", 1). */
  trustProxy?: string | number | boolean;
  /**
   * Second listener for Tailscale Serve only. Requests there may be identified by their Tailscale
   * login (Tailscale-User-Login) instead of a token. Never point any other proxy at it.
   */
  tailnetPort?: number;
  sources: SourceConfig[];
  /** Calendars provided by plugins. */
  calendarPlugins: FeedConfig[];
  feeds: FeedConfig[];
  plugins: string[];
}

function parsePublicUrl(raw: string | undefined, port: number): URL {
  const url = new URL(raw ?? `http://localhost:${port}`);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback) {
    throw new Error("PUBLIC_URL must use https unless it is localhost (OAuth requires it)");
  }
  if (url.pathname !== "/" || url.search || url.hash) throw new Error("PUBLIC_URL must be an origin, without path or query");
  return url;
}

function parseTrustProxy(raw: string | undefined): string | number | boolean | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw === "true" || raw === "false") return raw === "true";
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

function resolveSecret(value: string, env: NodeJS.ProcessEnv): string {
  if (!value.startsWith("env:")) return value;
  const name = value.slice(4);
  const resolved = env[name];
  if (!resolved) throw new Error(`Environment variable ${name} is not set`);
  return resolved;
}

/** Resolves "env:VAR" strings anywhere inside a JSON value. */
export function resolveSecrets(value: unknown, env: NodeJS.ProcessEnv = process.env): unknown {
  if (typeof value === "string") return resolveSecret(value, env);
  if (Array.isArray(value)) return value.map((v) => resolveSecrets(v, env));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveSecrets(v, env)]));
  }
  return value;
}

function resolvePluginInstance<T extends { options: Record<string, unknown>; webhookSecret?: string | undefined }>(
  cfg: T,
  env: NodeJS.ProcessEnv,
): T & { webhookSecret?: string } {
  const { webhookSecret, ...rest } = cfg;
  return {
    ...(rest as T),
    options: resolveSecrets(cfg.options, env) as Record<string, unknown>,
    ...(webhookSecret !== undefined ? { webhookSecret: resolveSecret(webhookSecret, env) } : {}),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const path = env.SOURCES_CONFIG ?? "config/sources.json";
  const file = fileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const ownerPassword = env.OWNER_PASSWORD;
  if (!ownerPassword || ownerPassword.length < 12) throw new Error("OWNER_PASSWORD must be set (12+ characters)");
  const port = Number(env.PORT ?? 8080);
  const trustProxy = parseTrustProxy(env.TRUST_PROXY);
  const tailnetPort = env.TAILNET_PORT ? Number(env.TAILNET_PORT) : undefined;
  if (tailnetPort !== undefined && (!Number.isInteger(tailnetPort) || tailnetPort <= 0 || tailnetPort === port)) {
    throw new Error("TAILNET_PORT must be a port number different from PORT");
  }
  return {
    port,
    databasePath: env.DATABASE_PATH ?? "data/hub.sqlite",
    syncIntervalMinutes: Number(env.SYNC_INTERVAL_MINUTES ?? 15),
    publicUrl: parsePublicUrl(env.PUBLIC_URL, port),
    ownerPassword,
    ...(trustProxy !== undefined ? { trustProxy } : {}),
    ...(tailnetPort !== undefined ? { tailnetPort } : {}),
    sources: file.sources.flatMap((s) => ("kind" in s ? [{ ...s, url: resolveSecret(s.url, env) }] : [])),
    calendarPlugins: file.sources.flatMap((s) => ("plugin" in s ? [resolvePluginInstance(s, env)] : [])),
    feeds: file.feeds.map((f) => resolvePluginInstance(f, env)),
    plugins: file.plugins,
  };
}
