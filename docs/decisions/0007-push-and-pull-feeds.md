# 0007 — Feeds take pushes (webhooks) as well as pulls

Status: accepted (2026-12-15). Extends 0005.

## Context

Feeds were pull-only: each plugin fetched a full snapshot on a schedule. Monitoring, ticketing, CI and most business tools push events instead (webhooks), and an alert that shows up five minutes late is not much use. The owner asked for webhooks in the input interface, separated at the right level so new tools are easy to plug in.

## Decision

Push and pull are two ways into the same feed, separated by layer:

- **Core** (`src/core/feeds.ts`): knows two kinds of update and nothing about HTTP. A pull returns a full snapshot (`replaceItems`); a push is incremental `FeedChanges` (`upsert` items, `remove` ids) given to `FeedService.ingest` (`applyChanges`). `fetchItems` is optional: a feed may be push-only.
- **Plugin** (`webhook.receive`): only translates a tool's payload into `FeedChanges`. It may add `verify` for tools that sign payloads (HMAC).
- **Transport** (`src/interfaces/http/app.ts`): `POST /hooks/<feed id>`, Bearer secret per feed (constant-time check), 1 MB limit, rate limit, audit entries, fixed error answers that never echo the payload.
- **Host** (`src/plugins/host.ts`): wires them, refuses a secret under 24 characters, a secret on a plugin without a webhook, and a push-only feed without a secret.

A push records a successful update but does not move the pull schedule, so the scheduled pull still runs and resyncs: the pull is the source of truth when a feed has both, which corrects missed or truncated pushes.

The first push plugin is Alertmanager (Prometheus), in a new `ops` domain read with the `ops:read` scope. It fits the business-first positioning (0006) and the owner's SRE background.

## Consequences

- A webhook for a new tool is one `receive` function plus a fixture test.
- Webhook endpoints must be reachable by the tool: on the same network, or through the same tunnel as the MCP endpoint.
- Not done yet: per-feed history of past events (resolved alerts disappear), replay protection for signed webhooks (timestamps), and pushing events out to clients (server-sent events); these come when a use needs them.
