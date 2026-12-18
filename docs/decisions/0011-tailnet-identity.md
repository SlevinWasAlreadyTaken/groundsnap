# 0011 — Tailnet identity for devices that cannot hold a secret; no public photo links

Status: accepted (2026-12-18). Replaces the signed public photo links of 0009. Points 3 to 5 generalized by [0012](0012-network-identity-and-yaml-config.md): Tailscale is one of two network identity adapters.

## Decision

1. Every data route, plugin routes included, goes through GroundSnap's authorization and the audit log. Plugins protect their data routes with `requireScope(...scopes)`, passed to `setup.routes` by the server. A plugin that needs it mounts no data route without it.
2. The iCloud Photos plugin serves `/plugins/<id>/photo/YYYY/MM/DD/<file>` to callers with `media:read` or `widgets:read`. No public or signed link.
3. GroundSnap is reached privately through Tailscale. A second listener, `TAILNET_PORT`, is for Tailscale Serve only. There, a request without a token is identified by `Tailscale-User-Login`, which Serve sets and strips from clients.
4. The owner allows a Tailscale login on the admin page, with scopes ("tailnet grant", stored with device tokens, kind `tailnet`). Revoking it stops access at once. A tailnet grant has no token and cannot be presented as one.
5. Tokens keep working on both listeners. The header is ignored on the main listener.

## Consequences

- A Claude iPhone widget can read GroundSnap and load photos with no secret in its code, if the iPhone is on the tailnet. Untested: that the Claude app's widgets reach a `ts.net` address through the iPhone's Tailscale connection.
- Nothing but `tailscale serve` may point at `TAILNET_PORT`.
- Funnel and tagged devices carry no identity: they need tokens.
