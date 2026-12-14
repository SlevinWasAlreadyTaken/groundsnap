# 0004 — Built-in OAuth 2.1 authorization server, plus device tokens

Status: accepted (2026-12-14)

## Context

The MVP used one static bearer token. That breaks the "no secrets in clients" principle, gives every client the same rights, and cannot be revoked per client. Claude's custom connectors expect the MCP authorization spec: OAuth 2.1 with discovery, dynamic client registration and PKCE.

## Decision

GroundSnap runs its own authorization server, built on the MCP SDK's OAuth router (`mcpAuthRouter`), which handles metadata, registration, PKCE checks and error formats. Our `GroundSnapOAuthProvider` holds the policy:

- **Discovery:** protected resource metadata (RFC 9728) at `/.well-known/oauth-protected-resource/mcp` (and at the root), authorization server metadata (RFC 8414). A 401 from `/mcp` carries `WWW-Authenticate: Bearer resource_metadata=...`.
- **Registration:** dynamic (RFC 7591). Redirect URIs must be https, http on loopback, or a private-use scheme (RFC 8252).
- **Consent:** the owner signs in with `OWNER_PASSWORD` on a server-rendered page, sees the client name and where the browser will return, and can untick scopes. The owner can only narrow what the client asked for.
- **Codes:** 5 minutes, single use, S256 PKCE required. A replayed code revokes every token it issued.
- **Tokens:** opaque, random 256-bit, stored only as SHA-256 hashes. Access tokens live 1 hour. Refresh tokens live 30 days and rotate; a reused refresh token revokes its whole family.
- **Audience:** every token is bound to `<PUBLIC_URL>/mcp` (RFC 8707). A token for another resource is refused.
- **Scopes:** one read scope per data domain: `calendar:read`, `media:read`, `mail:read`, `widgets:read`. MCP tools are registered only for the scopes a token holds, so a client never sees what it cannot use.
- **Device tokens:** widgets and screens cannot run a browser flow. The owner creates a named, scoped, non-expiring device token on the admin page; it is shown once, stored hashed, and revocable. This is outside the OAuth flow on purpose and is the only long-lived credential.
- **Admin page:** lists connected clients and device tokens with revoke buttons, and the recent audit log.
- **Owner session:** an HMAC-signed, HttpOnly, SameSite=Strict cookie, 12 hours, key random per process. Owner forms also check the `Origin` header (CSRF). Login and consent are rate limited.

## Why opaque tokens and not JWTs

There is a single resource server, and it is the authorization server. Opaque tokens make revocation immediate and leak nothing if logged. JWTs would only help if other services had to verify tokens on their own.

## Consequences

- The web layer moved from `node:http` to Express, because the SDK's router is Express-based.
- `DEV_TOKEN` is gone. New settings: `OWNER_PASSWORD`, `PUBLIC_URL` (https except on localhost), `TRUST_PROXY`.
- Restarting the server signs the owner out and drops consent requests in progress; issued tokens survive.
- Client secrets of confidential clients are stored as the SDK requires (compared in clear). Public clients with PKCE, like Claude, have none.
- Not done yet: one owner only (no multi-user), no passkey for the owner, no per-client rate limits on the API.
