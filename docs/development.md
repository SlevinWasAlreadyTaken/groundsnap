# Development

## Layout

```
packages/
  core/          @groundsnap/core          domain and ports, no dependencies
  plugin-api/    @groundsnap/plugin-api    plugin contract, helpers, contract test kit
  server/        @groundsnap/server        HTTP, MCP, OAuth, storage, plugin host
plugins/
  <id>/          @groundsnap/plugin-<id>   one adapter per folder: index.ts, fixtures/, contract.test.ts
deploy/
  Dockerfile                               the server image (build from the repository root)
  compose/compose.yaml                     Docker Compose deployment (compose.yaml at the root includes it)
  k8s/                                     Kustomize: base, components/icloud-photos, overlays/k3s, overlays/kind
  ci/smoke.sh                              smoke test run against a deployed server
config/                                    sources.example.json (copy to sources.json, gitignored)
docs/                                      spec, architecture, decisions, setup and deploy guides
.github/workflows/                         ci.yml, image.yml
```

The repository is one npm workspace. Each package and plugin has its own `package.json` and declares its dependencies on the others by name (`@groundsnap/core`), so any of them can move to its own repository without code changes.

## Commands

Run from the repository root.

| Command | Does |
|---|---|
| `npm install` | Installs every workspace and links them |
| `npm run typecheck` | Type-checks all packages and plugins against their sources |
| `npm test` | All tests: unit and contract, offline |
| `npm run test:contract` | The plugin contract suite only |
| `npx vitest run plugins/youtube` | Tests of one plugin |
| `npm run build` | Compiles each package to its `dist/` (needed only for production) |
| `npm run dev` | Runs the server from source, with reload. Needs `.env` and `config/sources.json` |
| `npm start` | Runs the built server (`npm run build` first) |
| `docker compose up -d --build` | Builds the image and runs the server (see [deploy/compose.md](deploy/compose.md)) |

Run `npm run typecheck` and `npm test` before every commit.

## How packages resolve

Each package exports its TypeScript sources under the `groundsnap-source` condition and its compiled `dist/` otherwise:

```json
"exports": { ".": { "groundsnap-source": "./src/index.ts", "types": "./dist/index.d.ts", "default": "./dist/index.js" } }
```

- `tsconfig.json` (typecheck), `vitest.config.ts` (tests) and `npm run dev` (`tsx --conditions=groundsnap-source`) use the sources: no build step while developing.
- `npm run build` compiles in dependency order (the order of `workspaces` in the root `package.json`). Production (`node packages/server/dist/main.js`) uses `dist/`.
- `plugins/icloud-photos` has no build: the server loads `./plugins/icloud-photos/index.ts` by path and Node runs it with type stripping (Node 22.18+).

## Adding a plugin

1. Create `plugins/<id>/` with `package.json` (`@groundsnap/plugin-<id>`, dependencies `@groundsnap/core`, `@groundsnap/plugin-api`), `index.ts` exporting the plugin as default, `fixtures/` with recorded responses.
2. Add `plugins/<id>/contract.test.ts` calling `pluginContract(plugin, spec)` with at least one case. Answer every request with `fakeFetch` from fixtures.
3. Add the folder to `workspaces` in the root `package.json`, before `packages/server`.
4. Built in: add it to the server's dependencies and to `BUILTIN_PLUGINS` in `packages/server/src/plugins/host.ts`. External: list its path under `plugins` in `config/sources.json`.
5. Write its setup guide in `docs/setup/`.

The contract and its options are described in [plugins.md](plugins.md).

## Contract tests

`@groundsnap/plugin-api/testing` provides `pluginContract(plugin, spec)`. For each plugin it checks:

- metadata: API version, id, name, domain, refresh interval, the right factory for the domain;
- options: valid cases parse, `invalidOptions` are rejected;
- each case: the descriptor matches the instance; pulled items or events are well formed (unique ids, valid dates, http(s) URLs, JSON data); `expectData` cases return data;
- widgets: valid descriptors, snapshots that are plain JSON;
- webhooks: a valid payload gives changes or `RESYNC`; `badWebhook` is rejected with `WebhookPayloadError` or a `ZodError`;
- failure: when the service fails, the pull rejects and the message holds none of `secrets`;
- setup: `status()` answers and routes mount;
- isolation: the global `fetch` is disabled, and `fakeFetch` throws on any request a case does not answer.

The kit also exports `fakeFetch`, `testContext`, `MemoryPluginStore` and `MemoryFeedRepository` for a plugin's own tests.

## Continuous integration

`.github/workflows/ci.yml` runs on every push to `main` and every pull request:

| Job | Runs |
|---|---|
| Typecheck and unit tests | `npm ci`, `npm run typecheck`, unit tests, `npm run build` |
| Plugin contracts | `npm run test:contract` |
| Docker Compose smoke test | builds the image, `docker compose up --wait` with `deploy/k8s/overlays/kind/sources.json`, then `deploy/ci/smoke.sh` |
| Kubernetes (Kind) deployment test | builds the image, creates a Kind cluster, loads the image, checks that the k3s overlay renders, applies `deploy/k8s/overlays/kind`, waits for the rollout, runs `deploy/ci/smoke.sh` through a port-forward |

`.github/workflows/image.yml` publishes `ghcr.io/slevinwasalreadytaken/groundsnap` on pushes to `main` (tag `main`), on `v*` tags, and with a `sha-<commit>` tag.

The smoke test checks `/health`, that `/widgets` refuses a request without a token, the OAuth resource metadata, and that the external `icloud-photos` plugin is loaded.
