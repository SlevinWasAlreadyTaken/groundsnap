# Decisions

One file per decision (`NNNN-title.md`): context, options, decision, consequences.
Status: `proposed`, `accepted` or `superseded`.

| # | Decision | Status |
|---|---|---|
| 0001 | [Proton read-only for the MVP](0001-proton-read-only-mvp.md) | accepted |
| 0002 | [TypeScript with a ports-and-adapters core](0002-typescript-hexagonal.md) | accepted |
| 0003 | [Name: GroundSnap](0003-name-groundsnap.md) | accepted |
| 0004 | [Built-in OAuth 2.1 authorization server, plus device tokens](0004-oauth-authorization-server.md) | accepted |
| 0005 | [Feeds and an in-process plugin system](0005-plugins-and-feeds.md) | accepted |
| 0006 | [Business-first positioning](0006-business-first-positioning.md) | accepted |
| 0007 | [Feeds take pushes (webhooks) as well as pulls](0007-push-and-pull-feeds.md) | accepted |
| 0008 | [Calendar plugins, and pushes that trigger a resync](0008-calendar-plugins-and-resync.md) | accepted |
| 0009 | [iCloud Photos as an external plugin, fed by icloudpd](0009-icloud-photos-external-plugin.md) | accepted |
| 0010 | [Monorepo packages, contract tests, Compose first, k3s and Kind](0010-monorepo-and-deployments.md) | accepted |
| 0011 | [Tailnet identity for devices that cannot hold a secret; no public photo links](0011-tailnet-identity.md) | accepted, generalized by 0012 |
| 0012 | [Network identity adapters (Tailscale, WireGuard); declarative YAML configuration; Helm](0012-network-identity-and-yaml-config.md) | accepted |

Still open (see the spec): licence and business model, hosting for individuals, widget spec format, companion app stack, connector contract format (OpenAPI / JSON Schema).
