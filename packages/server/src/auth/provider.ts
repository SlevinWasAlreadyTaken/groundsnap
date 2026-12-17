/**
 * GroundSnap's own OAuth 2.1 authorization server, following the MCP authorization spec.
 *
 * The MCP SDK's router handles the HTTP side (metadata, dynamic client registration,
 * PKCE verification, error formats); this class holds the policy:
 * - the owner approves every new client on a consent page, and can narrow the scopes;
 * - codes live 5 minutes and work once; a replayed code revokes what it issued;
 * - access tokens live 1 hour; refresh tokens rotate, and a reused one revokes its family;
 * - tokens are bound to this server (RFC 8707 resource);
 * - device tokens (for widgets, which cannot run a browser flow) are created by the owner
 *   from the admin page, scoped, revocable, and shown once.
 */
import type { Response } from "express";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Clock } from "@groundsnap/core";
import { ALL_SCOPES, isScope, normalizeScopes, type Scope } from "./scopes.js";
import { newId, newToken, sha256 } from "./secrets.js";
import type { AuthStore, TokenRecord } from "./store.js";

export interface PendingAuthorization {
  id: string;
  client: OAuthClientInformationFull;
  params: AuthorizationParams;
  requestedScopes: Scope[];
  resource: string;
  expiresAt: Date;
}

export interface ProviderOptions {
  /** Canonical resource identifier of this server, e.g. https://home.example/mcp. */
  resource: string;
  /** Other identifiers a client may send for the same server (e.g. the bare origin). */
  resourceAliases?: string[];
  /** Renders the consent page for a pending authorization. */
  renderConsent: (pending: PendingAuthorization, res: Response) => void;
  accessTokenTtlSeconds?: number;
  refreshTokenTtlSeconds?: number;
}

const CODE_TTL_MS = 5 * 60 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** https anywhere, http only on loopback (RFC 8252), or a private-use scheme like com.example.app:/cb. */
function acceptableRedirectUri(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") return LOOPBACK.has(url.hostname);
  return /^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+:$/.test(url.protocol);
}

const stripSlash = (s: string) => s.replace(/\/+$/, "");

export class GroundSnapOAuthProvider implements OAuthServerProvider {
  private readonly pending = new Map<string, PendingAuthorization>();
  private readonly accessTtl: number;
  private readonly refreshTtl: number;
  private readonly acceptedResources: Set<string>;

  constructor(
    private readonly store: AuthStore,
    private readonly clock: Clock,
    private readonly options: ProviderOptions,
  ) {
    this.accessTtl = options.accessTokenTtlSeconds ?? 3600;
    this.refreshTtl = options.refreshTokenTtlSeconds ?? 30 * 24 * 3600;
    this.acceptedResources = new Set([options.resource, ...(options.resourceAliases ?? [])].map(stripSlash));
  }

  get resource(): string {
    return this.options.resource;
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: async (clientId) => {
        const client = await this.store.getClient(clientId);
        return client && !client.revokedAt ? client.info : undefined;
      },
      registerClient: async (info) => {
        const uris = info.redirect_uris ?? [];
        if (uris.length === 0 || !uris.every(acceptableRedirectUri)) {
          throw new InvalidClientMetadataError(
            "redirect_uris must be https, http on localhost, or a private-use scheme (RFC 8252)",
          );
        }
        const full = info as OAuthClientInformationFull;
        await this.store.saveClient({ info: full, createdAt: this.clock.now(), revokedAt: null });
        return full;
      },
    };
  }

  // ---- Authorization: the consent step -------------------------------------------------

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const asked = params.scopes ?? [];
    const unknown = asked.filter((s) => !isScope(s));
    if (unknown.length) throw new InvalidScopeError(`Unknown scope: ${unknown.join(", ")}`);
    const resource = this.checkResource(params.resource);
    this.sweepPending();
    const pending: PendingAuthorization = {
      id: newId(24),
      client,
      params,
      // No scope requested: offer everything, the owner unticks what this client should not get.
      requestedScopes: asked.length ? normalizeScopes(asked) : [...ALL_SCOPES],
      resource,
      expiresAt: new Date(this.clock.now().getTime() + PENDING_TTL_MS),
    };
    this.pending.set(pending.id, pending);
    this.options.renderConsent(pending, res);
  }

  getPending(id: string): PendingAuthorization | undefined {
    const p = this.pending.get(id);
    if (!p || p.expiresAt <= this.clock.now()) return undefined;
    return p;
  }

  /** The owner approved: issue a one-time code and return where to send the browser. */
  async approve(id: string, grantedScopes: Iterable<string>): Promise<string> {
    const p = this.takePending(id);
    // The owner can only narrow what was asked, never widen it.
    const scopes = normalizeScopes(grantedScopes).filter((s) => p.requestedScopes.includes(s));
    if (scopes.length === 0) return this.errorRedirect(p, "access_denied", "No scope was granted");
    const code = newToken("gs_code");
    await this.store.saveCode({
      hash: sha256(code),
      clientId: p.client.client_id,
      codeChallenge: p.params.codeChallenge,
      redirectUri: p.params.redirectUri,
      scopes,
      resource: p.resource,
      familyId: newId(),
      expiresAt: new Date(this.clock.now().getTime() + CODE_TTL_MS),
      usedAt: null,
    });
    const url = new URL(p.params.redirectUri);
    url.searchParams.set("code", code);
    if (p.params.state !== undefined) url.searchParams.set("state", p.params.state);
    return url.href;
  }

  /** The owner refused. */
  deny(id: string): string {
    return this.errorRedirect(this.takePending(id), "access_denied", "The owner denied access");
  }

  // ---- Token endpoint -----------------------------------------------------------------

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const record = await this.store.getCode(sha256(code));
    if (!record || record.clientId !== client.client_id || record.expiresAt <= this.clock.now()) {
      throw new InvalidGrantError("Invalid or expired authorization code");
    }
    return record.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const hash = sha256(code);
    const record = await this.store.getCode(hash);
    const now = this.clock.now();
    if (!record || record.clientId !== client.client_id) throw new InvalidGrantError("Invalid authorization code");
    if (!(await this.store.consumeCode(hash, now))) {
      // OAuth 2.1 §4.1.3: a code used twice may mean it leaked. Revoke what it issued.
      await this.store.revokeFamily(record.familyId, now);
      throw new InvalidGrantError("Authorization code already used");
    }
    if (record.expiresAt <= now) throw new InvalidGrantError("Authorization code expired");
    if (redirectUri !== undefined && redirectUri !== record.redirectUri) {
      throw new InvalidGrantError("redirect_uri does not match the authorization request");
    }
    if (resource && stripSlash(resource.href) !== stripSlash(record.resource)) {
      throw new InvalidTargetError("resource does not match the authorization request");
    }
    return this.issuePair(client.client_id, record.scopes, record.resource, record.familyId);
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    const hash = sha256(refreshToken);
    const record = await this.store.getToken(hash);
    const now = this.clock.now();
    if (!record || record.kind !== "refresh" || record.clientId !== client.client_id) {
      throw new InvalidGrantError("Invalid refresh token");
    }
    if (record.revokedAt) {
      // A rotated refresh token came back: someone holds a copy. Kill the whole family.
      await this.store.revokeFamily(record.familyId, now);
      throw new InvalidGrantError("Refresh token reused; the session was revoked");
    }
    if (record.expiresAt && record.expiresAt <= now) throw new InvalidGrantError("Refresh token expired");
    if (resource && stripSlash(resource.href) !== stripSlash(record.resource)) {
      throw new InvalidTargetError("resource does not match the original grant");
    }
    let granted = record.scopes;
    if (scopes?.length) {
      const wider = scopes.filter((s) => !record.scopes.includes(s as Scope));
      if (wider.length) throw new InvalidScopeError(`Cannot widen scopes: ${wider.join(", ")}`);
      granted = normalizeScopes(scopes);
    }
    await this.store.revokeToken(hash, now);
    return this.issuePair(client.client_id, granted, record.resource, record.familyId);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const hash = sha256(token);
    const record = await this.store.getToken(hash);
    const now = this.clock.now();
    if (!record || (record.kind !== "access" && record.kind !== "device")) throw new InvalidTokenError("Invalid token");
    if (record.revokedAt) throw new InvalidTokenError("Token revoked");
    if (record.expiresAt && record.expiresAt <= now) throw new InvalidTokenError("Token expired");
    let label = record.label;
    if (record.kind === "access") {
      const client = await this.store.getClient(record.clientId);
      if (!client || client.revokedAt) throw new InvalidTokenError("Client revoked");
      label = client.info.client_name ?? null;
    }
    await this.store.touchToken(hash, now);
    return {
      token,
      clientId: record.clientId,
      scopes: record.scopes,
      ...(record.expiresAt ? { expiresAt: Math.floor(record.expiresAt.getTime() / 1000) } : {}),
      resource: new URL(record.resource),
      extra: { kind: record.kind, label },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const hash = sha256(request.token);
    const record = await this.store.getToken(hash);
    // RFC 7009: unknown tokens, or another client's, are silently ignored.
    if (!record || record.clientId !== client.client_id) return;
    const now = this.clock.now();
    if (record.kind === "refresh") await this.store.revokeFamily(record.familyId, now);
    else await this.store.revokeToken(hash, now);
  }

  // ---- Owner actions (admin page) ------------------------------------------------------

  /** Creates a long-lived, scoped token for a device such as an iPhone widget. Returned once, stored hashed. */
  async createDeviceToken(label: string, scopes: Iterable<string>): Promise<{ token: string; record: TokenRecord }> {
    const granted = normalizeScopes(scopes);
    if (granted.length === 0) throw new Error("A device token needs at least one scope");
    const token = newToken("gs_dt");
    const id = newId(8);
    const record: TokenRecord = {
      hash: sha256(token),
      kind: "device",
      clientId: `device:${id}`,
      scopes: granted,
      resource: this.options.resource,
      familyId: id,
      createdAt: this.clock.now(),
      expiresAt: null,
      revokedAt: null,
      label: label.trim().slice(0, 80) || "Device",
      lastUsedAt: null,
    };
    await this.store.saveToken(record);
    return { token, record };
  }

  /**
   * Allows a device on the owner's tailnet, identified by the Tailscale login that Tailscale Serve
   * puts in Tailscale-User-Login. No secret is issued: requests are trusted only on the tailnet
   * listener (TAILNET_PORT), where Tailscale Serve is the only caller.
   */
  async createTailnetGrant(label: string, login: string, scopes: Iterable<string>): Promise<TokenRecord> {
    const granted = normalizeScopes(scopes);
    if (granted.length === 0) throw new Error("A tailnet device needs at least one scope");
    const subject = normalizeTailnetLogin(login);
    if (!subject) throw new Error("Enter the Tailscale login, e.g. you@example.com or you@github");
    if (await this.store.findTailnetGrant(subject)) throw new Error("This Tailscale login is already allowed: revoke it first");
    const id = newId(8);
    const record: TokenRecord = {
      // Random and never shown: a tailnet grant has no token to present.
      hash: sha256(newToken("gs_dt")),
      kind: "tailnet",
      clientId: `tailnet:${id}`,
      scopes: granted,
      resource: this.options.resource,
      familyId: id,
      createdAt: this.clock.now(),
      expiresAt: null,
      revokedAt: null,
      label: label.trim().slice(0, 80) || "Tailscale device",
      lastUsedAt: null,
      subject,
    };
    await this.store.saveToken(record);
    return record;
  }

  /** The grant for a Tailscale login, if the owner allowed it and has not revoked it. Records its use. */
  async verifyTailnetLogin(login: string): Promise<TokenRecord | undefined> {
    const subject = normalizeTailnetLogin(login);
    if (!subject) return undefined;
    const record = await this.store.findTailnetGrant(subject);
    if (!record) return undefined;
    await this.store.touchToken(record.hash, this.clock.now());
    return record;
  }

  async revokeDevice(clientId: string): Promise<void> {
    await this.store.revokeClientTokens(clientId, this.clock.now());
  }

  async revokeClient(clientId: string): Promise<void> {
    const now = this.clock.now();
    await this.store.revokeClient(clientId, now);
    await this.store.revokeClientTokens(clientId, now);
  }

  // ---- internals ------------------------------------------------------------------------

  private checkResource(resource?: URL): string {
    if (!resource) return this.options.resource;
    if (!this.acceptedResources.has(stripSlash(resource.href))) {
      throw new InvalidTargetError(`This server only issues tokens for ${this.options.resource}`);
    }
    return this.options.resource;
  }

  private async issuePair(clientId: string, scopes: Scope[], resource: string, familyId: string): Promise<OAuthTokens> {
    const now = this.clock.now();
    const access = newToken("gs_at");
    const refresh = newToken("gs_rt");
    const base = { clientId, scopes, resource, familyId, createdAt: now, revokedAt: null, label: null, lastUsedAt: null };
    await this.store.saveToken({
      ...base,
      hash: sha256(access),
      kind: "access",
      expiresAt: new Date(now.getTime() + this.accessTtl * 1000),
    });
    await this.store.saveToken({
      ...base,
      hash: sha256(refresh),
      kind: "refresh",
      expiresAt: new Date(now.getTime() + this.refreshTtl * 1000),
    });
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: this.accessTtl,
      refresh_token: refresh,
      scope: scopes.join(" "),
    };
  }

  private takePending(id: string): PendingAuthorization {
    const p = this.getPending(id);
    this.pending.delete(id);
    if (!p) throw new Error("This authorization request expired or was already answered");
    return p;
  }

  private errorRedirect(p: PendingAuthorization, error: string, description: string): string {
    const url = new URL(p.params.redirectUri);
    url.searchParams.set("error", error);
    url.searchParams.set("error_description", description);
    if (p.params.state !== undefined) url.searchParams.set("state", p.params.state);
    return url.href;
  }

  private sweepPending(): void {
    const now = this.clock.now();
    for (const [id, p] of this.pending) if (p.expiresAt <= now) this.pending.delete(id);
  }
}

/** Tailscale logins compare case-insensitively; anything that is not a plain login is refused. */
export function normalizeTailnetLogin(login: string): string | undefined {
  const value = login.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+$/.test(value) && value.length <= 200 ? value : undefined;
}
