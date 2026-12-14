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
  devToken: string;
  sources: SourceConfig[];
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
  const devToken = env.DEV_TOKEN;
  if (!devToken || devToken.length < 32) throw new Error("DEV_TOKEN must be set (32+ chars) until OAuth lands");
  return {
    port: Number(env.PORT ?? 8080),
    databasePath: env.DATABASE_PATH ?? "data/hub.sqlite",
    syncIntervalMinutes: Number(env.SYNC_INTERVAL_MINUTES ?? 15),
    devToken,
    sources: file.sources.map((s) => ({ ...s, url: resolveSecret(s.url) })),
  };
}
