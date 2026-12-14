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

const fileSchema = z.object({ sources: z.array(sourceSchema) });

export type SourceConfig = z.infer<typeof sourceSchema>;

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
  sources: SourceConfig[];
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

function resolveSecret(value: string): string {
  if (!value.startsWith("env:")) return value;
  const name = value.slice(4);
  const resolved = process.env[name];
  if (!resolved) throw new Error(`Environment variable ${name} is not set`);
  return resolved;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const path = env.SOURCES_CONFIG ?? "config/sources.json";
  const file = fileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const ownerPassword = env.OWNER_PASSWORD;
  if (!ownerPassword || ownerPassword.length < 12) throw new Error("OWNER_PASSWORD must be set (12+ characters)");
  const port = Number(env.PORT ?? 8080);
  const trustProxy = parseTrustProxy(env.TRUST_PROXY);
  return {
    port,
    databasePath: env.DATABASE_PATH ?? "data/hub.sqlite",
    syncIntervalMinutes: Number(env.SYNC_INTERVAL_MINUTES ?? 15),
    publicUrl: parsePublicUrl(env.PUBLIC_URL, port),
    ownerPassword,
    ...(trustProxy !== undefined ? { trustProxy } : {}),
    sources: file.sources.map((s) => ({ ...s, url: resolveSecret(s.url) })),
  };
}
