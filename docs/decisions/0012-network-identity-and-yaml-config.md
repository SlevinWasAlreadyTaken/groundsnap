# 0012 — Network identity adapters; declarative YAML configuration; Helm

Status: accepted (2026-12-18).

## Decision

1. Network identity is a port with two adapters, chosen in the configuration: `tailscale` (the login Tailscale Serve sets) and `wireguard` (the tunnel address of a configured peer, read from the last `X-Forwarded-For` entry of the TLS proxy on the WireGuard interface, or from the socket). Grants are stored as `<adapter>:<device>`.
2. All configuration is YAML documents shaped like Kubernetes objects (`apiVersion: groundsnap.dev/v1alpha1`, `kind`, `metadata.name`, `spec`): `Server`, `Calendar`, `Feed`. A file or a directory of files, read once at start-up. No CRDs and no controller.
3. Secrets are references only: `{ valueFrom: { env: NAME } }` or `{ valueFrom: { file: PATH } }`. Secret fields refuse plain values. Environment variables no longer carry settings.
4. Docker Compose passes secrets as files (Compose `secrets:`, `/run/secrets`), with `.env` optional. The Helm chart renders `values.config` into a ConfigMap and mounts a Secret the owner provides as files (and optionally as environment variables), so External Secrets or Sealed Secrets need no change to the YAML.
5. The Helm chart replaces the Kustomize manifests. CI lints it and installs it on Kind.
6. A JSON Schema of the documents is generated from the code and committed, for editors and CI.

## Consequences

- The same configuration files run under `npm run dev`, Compose and Kubernetes.
- Existing Tailscale grants are migrated to `tailscale:<login>` at start-up.
- WireGuard needs a certificate for a private name (DNS challenge) because widgets require https.
