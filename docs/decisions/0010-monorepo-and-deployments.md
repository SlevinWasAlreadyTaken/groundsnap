# 0010 — Monorepo packages, contract tests, Compose first, k3s and Kind

Status: accepted (2026-12-18)

## Decision

1. One repository, npm workspaces: `packages/core`, `packages/plugin-api`, `packages/server`, and one package per plugin in `plugins/<id>`. Packages depend on each other by name, so any of them can move to its own repository.
2. Dependency direction: `core` ← `plugin-api` ← plugins; the server depends on all of them. A plugin never imports the server.
3. Every plugin passes one shared contract suite (`@groundsnap/plugin-api/testing`). CI runs it as its own job.
4. Docker Compose is the reference deployment, for self-hosting and for one server per customer.
5. Kubernetes: Kustomize manifests. k3s for a single-node server; Kind only in CI, to test the manifests and the image.
6. CI on GitHub Actions: typecheck and unit tests, contracts, a Compose smoke test, a Kind deployment test. The image is published to GHCR from `main` and from `v*` tags.

## Consequences

- Development and tests use the packages' TypeScript sources (`groundsnap-source` condition); production uses each package's `dist/`.
- The plugin API version (`PLUGIN_API_VERSION`) and the contract suite define what a plugin must do.
- A Helm chart is not provided; companies that run their own cluster use the Kustomize base.
