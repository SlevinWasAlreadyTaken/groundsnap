# 0006 — Business-first positioning

Status: accepted (2026-12-14). Refines 0003.

## Context

The first pitch leaned on privacy ("your data stays on your hardware"). That claim is weak against official AI connectors: once an AI reads data, it reaches the AI provider either way. The owner asked where the real value is, and for whom.

## Decision

GroundSnap is pitched first to **businesses**, as a self-hosted gateway between their tools and AI agents, dashboards and widgets. The value, in order:

1. **Reach:** the long tail of tools with no official connector (internal apps, private or self-hosted APIs, ERPs, alert mails), each added as a small plugin.
2. **Control:** one place for credentials, per-domain scopes, revocation and an audit log, instead of each employee wiring AI on their own.
3. **Less data out:** snapshots and summaries rather than raw tables.
4. **No AI lock-in:** the same endpoint for any MCP client, local models included.

Privacy stays a design default and is stated honestly, not sold as the main benefit.

**Individuals who self-host** remain supported and get a short mention (last slide, end of the README pitch). They are the open-source community, not the revenue.

**Business model:** open core. A paid Pro offer adds what companies need: company sign-in (OIDC), per-person access, write actions with approval, Postgres and backups, isolated and signed plugins, support, managed hosting.

## Consequences

- A "Teams" phase joins the roadmap after the mail source and the morning widget.
- The first built-in plugins (YouTube, AniList, Spotify) stay: they were quick to test and prove the plugin contract. Business plugins come next.
- Many small businesses do not run servers: managed hosting or IT-service partners are part of the offer, not an afterthought.
- Competition is other MCP gateways; the difference is self-hosting, data merging into snapshots, scopes per data domain, and screens as well as agents.
