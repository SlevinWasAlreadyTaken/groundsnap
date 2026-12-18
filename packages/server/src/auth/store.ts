/**
 * Port for everything the authorization server persists: registered clients,
 * authorization codes and tokens. SQLite and in-memory adapters implement it.
 *
 * Codes and tokens are never stored in clear: only their SHA-256 hash, so a
 * leaked database does not leak usable credentials.
 */
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Scope } from "./scopes.js";

export interface StoredClient {
  info: OAuthClientInformationFull;
  createdAt: Date;
  revokedAt: Date | null;
}

export interface AuthCodeRecord {
  hash: string;
  clientId: string;
  codeChallenge: string;
  redirectUri: string;
  scopes: Scope[];
  resource: string;
  /** Tokens issued from this code share this family, so a replayed code can revoke them all. */
  familyId: string;
  expiresAt: Date;
  usedAt: Date | null;
}

/** "network": a device identified by the private network (Tailscale, WireGuard) instead of a token. */
export type TokenKind = "access" | "refresh" | "device" | "network";

export interface TokenRecord {
  hash: string;
  kind: TokenKind;
  clientId: string;
  scopes: Scope[];
  resource: string;
  /** Rotation family: a refresh token used twice revokes the whole family. */
  familyId: string;
  createdAt: Date;
  /** null = no expiry (device tokens). */
  expiresAt: Date | null;
  revokedAt: Date | null;
  /** Human label for device tokens, e.g. "iPhone widget". */
  label: string | null;
  lastUsedAt: Date | null;
  /** For kind "network": "<adapter>:<device id>", e.g. "tailscale:you@example.com", "wireguard:iphone". */
  subject?: string | null;
}

export interface AuthStore {
  getClient(clientId: string): Promise<StoredClient | undefined>;
  saveClient(client: StoredClient): Promise<void>;
  listClients(): Promise<StoredClient[]>;
  revokeClient(clientId: string, at: Date): Promise<void>;

  saveCode(code: AuthCodeRecord): Promise<void>;
  getCode(hash: string): Promise<AuthCodeRecord | undefined>;
  /** Marks the code used. Returns false if it was already used (replay). Must be atomic. */
  consumeCode(hash: string, at: Date): Promise<boolean>;

  saveToken(token: TokenRecord): Promise<void>;
  getToken(hash: string): Promise<TokenRecord | undefined>;
  touchToken(hash: string, at: Date): Promise<void>;
  revokeToken(hash: string, at: Date): Promise<void>;
  revokeFamily(familyId: string, at: Date): Promise<void>;
  revokeClientTokens(clientId: string, at: Date): Promise<void>;
  /** Device tokens and network grants, newest first. */
  listDeviceTokens(): Promise<TokenRecord[]>;
  /** The active (not revoked) network grant for a subject. */
  findNetworkGrant(subject: string): Promise<TokenRecord | undefined>;
}
