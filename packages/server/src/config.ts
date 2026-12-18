/**
 * Declarative configuration: YAML documents in the style of Kubernetes objects (apiVersion, kind,
 * metadata.name, spec), read once at start-up. No custom resources and no reconciliation loop: the
 * same files work under Docker Compose and, through the Helm chart's ConfigMap, under Kubernetes.
 *
 * GROUNDSNAP_CONFIG (default config/groundsnap.yaml) is a file or a directory. A directory is read in
 * name order, every *.yaml and *.yml file in it; each file may hold several documents (---).
 *
 * Kinds (apiVersion groundsnap.dev/v1alpha1):
 *   Server    exactly one: public URL, port, database, owner password, plugin modules, network access
 *   Calendar  a calendar: an iCal link (spec.ics) or a calendar plugin (spec.plugin)
 *   Feed      a feed from a plugin (YouTube, Alertmanager, iCloud Photos...)
 *
 * Secrets never appear in the files. A secret is a reference that is resolved at start-up:
 *   { valueFrom: { env: NAME } }    an environment variable
 *   { valueFrom: { file: PATH } }   a file, e.g. a Docker or Kubernetes secret under /run/secrets
 * Fields that hold secrets (passwords, iCal links, webhook secrets) accept only a reference. Plugin
 * options accept a reference anywhere a string goes.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseAllDocuments } from "yaml";
import { z } from "zod";

export const API_VERSION = "groundsnap.dev/v1alpha1";

const name = z.string().regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/, "lowercase letters, digits and dashes");
const pluginId = z.string().regex(/^[a-z0-9-]+$/);

export const secretRef = z
  .object({
    valueFrom: z.union([
      z.object({ env: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/) }).strict(),
      z.object({ file: z.string().min(1) }).strict(),
    ]),
  })
  .strict()
  .describe("A secret, read from an environment variable or a file at start-up");
export type SecretRef = z.infer<typeof secretRef>;

const metadata = z.object({ name, labels: z.record(z.string(), z.string()).optional() }).strict();

const wireguardPeer = z.object({ name, address: z.string().min(2) }).strict();

const networkSpec = z
  .object({
    listener: z.object({ port: z.number().int().min(1).max(65535) }).strict(),
    identity: z
      .object({
        tailscale: z.object({}).strict().optional(),
        wireguard: z
          .object({
            clientAddress: z.enum(["forwarded", "socket"]).default("forwarded"),
            peers: z.array(wireguardPeer).min(1),
          })
          .strict()
          .optional(),
      })
      .strict()
      .refine((i) => (i.tailscale ? 1 : 0) + (i.wireguard ? 1 : 0) === 1, "set exactly one of tailscale, wireguard"),
  })
  .strict();

const serverSpec = z
  .object({
    publicUrl: z.string().url(),
    port: z.number().int().min(1).max(65535).default(8080),
    trustProxy: z.union([z.boolean(), z.number().int().min(0), z.string().min(1)]).optional(),
    database: z.object({ path: z.string().min(1).default("data/hub.sqlite") }).strict().default({ path: "data/hub.sqlite" }),
    calendarSyncMinutes: z.number().int().min(1).default(15),
    owner: z.object({ password: secretRef }).strict(),
    /** Extra plugin modules (paths or package names). They run with the server's rights. */
    plugins: z.array(z.string().min(1)).default([]),
    network: networkSpec.optional(),
  })
  .strict();

const pluginInstanceFields = {
  label: z.string().min(1),
  color: z.string().optional(),
  plugin: pluginId,
  options: z.record(z.string(), z.unknown()).default({}),
  webhookSecret: secretRef.optional(),
};

const calendarSpec = z.union([
  z.object({ label: z.string().min(1), color: z.string().optional(), ics: z.object({ url: secretRef }).strict() }).strict(),
  z.object(pluginInstanceFields).strict(),
]);

const feedSpec = z.object({ ...pluginInstanceFields, refreshMinutes: z.number().int().min(1).optional() }).strict();

const header = { apiVersion: z.literal(API_VERSION), metadata };
export const configDocument = z.discriminatedUnion("kind", [
  z.object({ ...header, kind: z.literal("Server"), spec: serverSpec }).strict(),
  z.object({ ...header, kind: z.literal("Calendar"), spec: calendarSpec }).strict(),
  z.object({ ...header, kind: z.literal("Feed"), spec: feedSpec }).strict(),
]);
export type ConfigDocument = z.infer<typeof configDocument>;

// ---- What the server uses ------------------------------------------------------------------

export interface SourceConfig {
  id: string;
  label: string;
  kind: "ics";
  url: string;
  color?: string;
}

export interface FeedConfig {
  id: string;
  label: string;
  plugin: string;
  color?: string;
  refreshMinutes?: number;
  options: Record<string, unknown>;
  webhookSecret?: string;
}

export type NetworkIdentityConfig =
  | { kind: "tailscale" }
  | { kind: "wireguard"; clientAddress: "forwarded" | "socket"; peers: { name: string; address: string }[] };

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
  /** Second listener, reached only through the private network's front (Tailscale Serve, WireGuard proxy). */
  network?: { port: number; identity: NetworkIdentityConfig };
  sources: SourceConfig[];
  /** Calendars provided by plugins. */
  calendarPlugins: FeedConfig[];
  feeds: FeedConfig[];
  plugins: string[];
}

// ---- Secrets ---------------------------------------------------------------------------------

export interface SecretSources {
  env: NodeJS.ProcessEnv;
  readFile: (path: string) => string;
}

const defaultSecretSources: SecretSources = { env: process.env, readFile: (p) => readFileSync(p, "utf8") };

const isSecretRef = (value: unknown): value is SecretRef => secretRef.safeParse(value).success;

/** Resolves one reference. Errors name the reference, never a value. */
export function resolveSecret(ref: SecretRef, where: string, from: SecretSources = defaultSecretSources): string {
  const source = ref.valueFrom;
  if ("env" in source) {
    const value = from.env[source.env];
    if (!value) throw new Error(`${where}: environment variable ${source.env} is not set`);
    return value;
  }
  let value: string;
  try {
    value = from.readFile(source.file);
  } catch {
    throw new Error(`${where}: secret file ${source.file} cannot be read`);
  }
  // Files written by editors and `echo` end with a newline that is not part of the secret.
  value = value.replace(/\r?\n$/, "");
  if (!value) throw new Error(`${where}: secret file ${source.file} is empty`);
  return value;
}

/** Resolves every secret reference inside a value (plugin options). */
export function resolveSecrets(value: unknown, where: string, from: SecretSources = defaultSecretSources): unknown {
  if (isSecretRef(value)) return resolveSecret(value, where, from);
  if (Array.isArray(value)) return value.map((v, i) => resolveSecrets(v, `${where}[${i}]`, from));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveSecrets(v, `${where}.${k}`, from)]));
  }
  return value;
}

// ---- Loading --------------------------------------------------------------------------------

function parsePublicUrl(raw: string, port: number): URL {
  const url = new URL(raw || `http://localhost:${port}`);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback) {
    throw new Error("Server spec.publicUrl must use https unless it is localhost (OAuth requires it)");
  }
  if (url.pathname !== "/" || url.search || url.hash) throw new Error("Server spec.publicUrl must be an origin, without path or query");
  return url;
}

/** Reads the YAML files at `path` (a file or a directory) into raw documents, with where each came from. */
export function readConfigFiles(path: string): { source: string; document: unknown }[] {
  const files = statSync(path).isDirectory()
    ? readdirSync(path)
        .filter((f) => /\.ya?ml$/.test(f))
        .sort()
        .map((f) => join(path, f))
    : [path];
  const out: { source: string; document: unknown }[] = [];
  for (const file of files) {
    const docs = parseAllDocuments(readFileSync(file, "utf8"));
    if (!Array.isArray(docs)) throw new Error(`${file}: not a YAML stream`);
    docs.forEach((doc, i) => {
      if (doc.errors.length) throw new Error(`${file} (document ${i + 1}): ${doc.errors[0]!.message}`);
      const value = doc.toJS() as unknown;
      if (value !== null && value !== undefined) out.push({ source: `${file} (document ${i + 1})`, document: value });
    });
  }
  return out;
}

/** Validates documents. Errors name the file, the object and the field, never a value. */
export function parseDocuments(raw: { source: string; document: unknown }[]): ConfigDocument[] {
  const docs = raw.map(({ source, document }) => {
    const parsed = configDocument.safeParse(document);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const d = document as { kind?: unknown; metadata?: { name?: unknown } };
      const what = typeof d?.kind === "string" ? `${d.kind}/${String(d.metadata?.name ?? "?")}` : "document";
      throw new Error(`${source}: ${what}: ${issue.path.join(".") || "(root)"}: ${issue.message}`);
    }
    return parsed.data;
  });
  const seen = new Set<string>();
  for (const d of docs) {
    // Calendars and feeds share one id space: both appear in URLs (/hooks/<id>, /plugins/<id>).
    const key = d.kind === "Server" ? "Server" : `id:${d.metadata.name}`;
    if (seen.has(key)) throw new Error(d.kind === "Server" ? "More than one Server object" : `Two objects are named "${d.metadata.name}"`);
    seen.add(key);
  }
  if (!seen.has("Server")) throw new Error("No Server object in the configuration");
  return docs;
}

export function buildAppConfig(docs: ConfigDocument[], from: SecretSources = defaultSecretSources): AppConfig {
  const server = docs.find((d) => d.kind === "Server")!.spec as z.infer<typeof serverSpec>;
  const ownerPassword = resolveSecret(server.owner.password, "Server spec.owner.password", from);
  if (ownerPassword.length < 12) throw new Error("Server spec.owner.password must be at least 12 characters");
  const network = server.network;
  if (network && network.listener.port === server.port) throw new Error("Server spec.network.listener.port must differ from spec.port");

  const instance = (kind: string, id: string, spec: z.infer<typeof feedSpec> | z.infer<typeof calendarSpec>): FeedConfig => {
    const s = spec as z.infer<typeof feedSpec>;
    const where = `${kind}/${id}`;
    return {
      id,
      label: s.label,
      plugin: s.plugin,
      options: resolveSecrets(s.options, `${where} spec.options`, from) as Record<string, unknown>,
      ...(s.color ? { color: s.color } : {}),
      ...(s.refreshMinutes !== undefined ? { refreshMinutes: s.refreshMinutes } : {}),
      ...(s.webhookSecret ? { webhookSecret: resolveSecret(s.webhookSecret, `${where} spec.webhookSecret`, from) } : {}),
    };
  };

  const sources: SourceConfig[] = [];
  const calendarPlugins: FeedConfig[] = [];
  const feeds: FeedConfig[] = [];
  for (const d of docs) {
    const id = d.metadata.name;
    if (d.kind === "Calendar") {
      if ("ics" in d.spec) {
        sources.push({
          id,
          label: d.spec.label,
          kind: "ics",
          url: resolveSecret(d.spec.ics.url, `Calendar/${id} spec.ics.url`, from),
          ...(d.spec.color ? { color: d.spec.color } : {}),
        });
      } else {
        calendarPlugins.push(instance("Calendar", id, d.spec));
      }
    } else if (d.kind === "Feed") {
      feeds.push(instance("Feed", id, d.spec));
    }
  }

  return {
    port: server.port,
    databasePath: server.database.path,
    syncIntervalMinutes: server.calendarSyncMinutes,
    publicUrl: parsePublicUrl(server.publicUrl, server.port),
    ownerPassword,
    ...(server.trustProxy !== undefined ? { trustProxy: server.trustProxy } : {}),
    ...(network
      ? {
          network: {
            port: network.listener.port,
            identity: network.identity.wireguard
              ? { kind: "wireguard" as const, clientAddress: network.identity.wireguard.clientAddress, peers: network.identity.wireguard.peers }
              : { kind: "tailscale" as const },
          },
        }
      : {}),
    sources,
    calendarPlugins,
    feeds,
    plugins: server.plugins,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const path = env.GROUNDSNAP_CONFIG ?? "config/groundsnap.yaml";
  return buildAppConfig(parseDocuments(readConfigFiles(path)), { env, readFile: (p) => readFileSync(p, "utf8") });
}

/** JSON Schema of one configuration document, for editors (yaml-language-server) and CI. */
export function configJsonSchema(): unknown {
  return z.toJSONSchema(configDocument, { io: "input", unrepresentable: "any" });
}
