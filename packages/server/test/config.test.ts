import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { buildAppConfig, configJsonSchema, parseDocuments, readConfigFiles, resolveSecrets, type SecretSources } from "../src/config.js";

const header = "apiVersion: groundsnap.dev/v1alpha1";
const SERVER = `${header}
kind: Server
metadata: { name: groundsnap }
spec:
  publicUrl: http://localhost:8080
  owner:
    password: { valueFrom: { env: OWNER_PASSWORD } }
  plugins: [./plugins/icloud-photos/index.ts]
`;
const from = (env: Record<string, string>, files: Record<string, string> = {}): SecretSources => ({
  env,
  readFile: (p) => {
    if (!(p in files)) throw new Error("ENOENT");
    return files[p]!;
  },
});
const ENV = { OWNER_PASSWORD: "correct horse battery staple", PROTON: "https://calendar.proton.me/secret", HOOK: "x".repeat(32) };

function dir(files: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), "gs-config-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(d, name), content);
  return d;
}
const load = (path: string, f = from(ENV)) => buildAppConfig(parseDocuments(readConfigFiles(path)), f);

describe("YAML configuration", () => {
  it("reads a directory of files with several documents each, in name order", () => {
    const d = dir({
      "00-server.yaml": SERVER,
      "10-calendars.yaml": `${header}
kind: Calendar
metadata: { name: proton }
spec:
  label: Proton
  color: "#6d4aff"
  ics:
    url: { valueFrom: { env: PROTON } }
---
${header}
kind: Calendar
metadata: { name: google }
spec:
  label: Google
  plugin: google-calendar
  options:
    clientId: { valueFrom: { env: GID } }
    clientSecret: { valueFrom: { file: /run/secrets/google_client_secret } }
`,
      "20-feeds.yml": `${header}
kind: Feed
metadata: { name: prod }
spec:
  label: Production
  plugin: alertmanager
  refreshMinutes: 2
  webhookSecret: { valueFrom: { env: HOOK } }
  options: { url: http://alertmanager:9093 }
`,
      "notes.txt": "ignored",
    });
    const config = load(d, from({ ...ENV, GID: "google-client-id" }, { "/run/secrets/google_client_secret": "file-secret\n" }));
    expect(config.ownerPassword).toBe(ENV.OWNER_PASSWORD);
    expect(config.databasePath).toBe("data/hub.sqlite");
    expect(config.plugins).toEqual(["./plugins/icloud-photos/index.ts"]);
    expect(config.sources).toEqual([{ id: "proton", label: "Proton", kind: "ics", url: ENV.PROTON, color: "#6d4aff" }]);
    expect(config.calendarPlugins[0]).toMatchObject({ id: "google", plugin: "google-calendar", options: { clientId: "google-client-id", clientSecret: "file-secret" } });
    expect(config.feeds[0]).toMatchObject({ id: "prod", refreshMinutes: 2, webhookSecret: ENV.HOOK });
    expect(config.network).toBeUndefined();
  });

  it("configures network access with Tailscale or WireGuard", () => {
    const ts = load(dir({ "s.yaml": SERVER + "  network:\n    listener: { port: 8090 }\n    identity: { tailscale: {} }\n" }));
    expect(ts.network).toEqual({ port: 8090, identity: { kind: "tailscale" } });
    const wg = load(
      dir({
        "s.yaml":
          SERVER +
          "  network:\n    listener: { port: 8090 }\n    identity:\n      wireguard:\n        peers:\n          - { name: iphone, address: 10.8.0.2 }\n",
      }),
    );
    expect(wg.network).toEqual({ port: 8090, identity: { kind: "wireguard", clientAddress: "forwarded", peers: [{ name: "iphone", address: "10.8.0.2" }] } });
    const both = dir({ "s.yaml": SERVER + "  network:\n    listener: { port: 8090 }\n    identity: { tailscale: {}, wireguard: { peers: [{ name: a, address: 10.8.0.2 }] } }\n" });
    expect(() => load(both)).toThrow(/exactly one of tailscale, wireguard/);
  });

  it("refuses a secret written in clear where a reference is required", () => {
    const d = dir({ "s.yaml": SERVER.replace("password: { valueFrom: { env: OWNER_PASSWORD } }", "password: hunter2hunter2hunter2") });
    expect(() => load(d)).toThrow(/Server\/groundsnap: spec\.owner\.password/);
    expect(() => load(d)).not.toThrow(/hunter2/);
  });

  it("names the missing secret, never a value", () => {
    const d = dir({ "s.yaml": SERVER });
    expect(() => load(d, from({}))).toThrow("Server spec.owner.password: environment variable OWNER_PASSWORD is not set");
    expect(() => resolveSecrets({ a: { valueFrom: { file: "/nope" } } }, "Feed/x spec.options", from({}))).toThrow(
      "Feed/x spec.options.a: secret file /nope cannot be read",
    );
  });

  it("rejects unknown kinds, unknown fields, duplicates and a missing Server", () => {
    expect(() => load(dir({ "s.yaml": SERVER + "  colour: red\n" }))).toThrow(/Server\/groundsnap/);
    expect(() => load(dir({ "s.yaml": SERVER.replace("kind: Server", "kind: Widget") }))).toThrow(/kind/);
    const feed = (n: string) => `${header}\nkind: Feed\nmetadata: { name: ${n} }\nspec: { label: X, plugin: youtube }\n`;
    expect(() => load(dir({ "a.yaml": SERVER, "b.yaml": `${feed("same")}---\n${feed("same")}` }))).toThrow(/Two objects are named "same"/);
    expect(() => load(dir({ "b.yaml": feed("x") }))).toThrow(/No Server object/);
    expect(() => load(dir({ "s.yaml": SERVER.replace("http://localhost:8080", "http://home.example") }))).toThrow(/https/);
  });

  it("ships an example that validates and a schema that is up to date", () => {
    const root = new URL("../../../config/", import.meta.url).pathname;
    const docs = parseDocuments(readConfigFiles(join(root, "groundsnap.example.yaml")));
    expect(docs.map((d) => d.kind)).toContain("Server");
    const committed = JSON.parse(readFileSync(join(root, "groundsnap.schema.json"), "utf8")) as unknown;
    expect(committed, "run npm run config:schema").toEqual(JSON.parse(JSON.stringify(configJsonSchema())));
  });
});

it("keeps the example directory valid too", () => {
  const d = new URL("../../../deploy/ci/config/", import.meta.url).pathname;
  mkdirSync(d, { recursive: true });
  expect(parseDocuments(readConfigFiles(d)).length).toBeGreaterThan(0);
});
