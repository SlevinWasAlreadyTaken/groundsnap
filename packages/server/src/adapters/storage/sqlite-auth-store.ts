/** AuthStore on SQLite (node:sqlite). Only hashes of codes and tokens are stored. */
import type { DatabaseSync } from "node:sqlite";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { AuthCodeRecord, AuthStore, StoredClient, TokenKind, TokenRecord } from "../../auth/store.js";
import type { Scope } from "../../auth/scopes.js";

export function migrateAuthTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id     TEXT PRIMARY KEY,
      info          TEXT NOT NULL,
      created_ms    INTEGER NOT NULL,
      revoked_ms    INTEGER
    );
    CREATE TABLE IF NOT EXISTS oauth_codes (
      hash          TEXT PRIMARY KEY,
      client_id     TEXT NOT NULL,
      challenge     TEXT NOT NULL,
      redirect_uri  TEXT NOT NULL,
      scopes        TEXT NOT NULL,
      resource      TEXT NOT NULL,
      family_id     TEXT NOT NULL,
      expires_ms    INTEGER NOT NULL,
      used_ms       INTEGER
    );
    CREATE TABLE IF NOT EXISTS oauth_tokens (
      hash          TEXT PRIMARY KEY,
      kind          TEXT NOT NULL,
      client_id     TEXT NOT NULL,
      scopes        TEXT NOT NULL,
      resource      TEXT NOT NULL,
      family_id     TEXT NOT NULL,
      created_ms    INTEGER NOT NULL,
      expires_ms    INTEGER,
      revoked_ms    INTEGER,
      label         TEXT,
      last_used_ms  INTEGER
    );
    CREATE INDEX IF NOT EXISTS oauth_tokens_family ON oauth_tokens (family_id);
    CREATE INDEX IF NOT EXISTS oauth_tokens_client ON oauth_tokens (client_id);
  `);
  // Network grants: the subject ("<adapter>:<device id>") a grant is for.
  const columns = db.prepare("PRAGMA table_info(oauth_tokens)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "subject")) db.exec("ALTER TABLE oauth_tokens ADD COLUMN subject TEXT");
  // Grants made before adapters existed were Tailscale grants.
  db.exec("UPDATE oauth_tokens SET kind = 'network', subject = 'tailscale:' || subject WHERE kind = 'tailnet'");
  db.exec("CREATE INDEX IF NOT EXISTS oauth_tokens_subject ON oauth_tokens (kind, subject)");
}

interface TokenRow {
  hash: string;
  kind: string;
  client_id: string;
  scopes: string;
  resource: string;
  family_id: string;
  created_ms: number;
  expires_ms: number | null;
  revoked_ms: number | null;
  label: string | null;
  last_used_ms: number | null;
  subject: string | null;
}

const date = (ms: number | null) => (ms === null ? null : new Date(ms));
const scopesOf = (s: string) => (s ? s.split(" ") : []) as Scope[];

const toToken = (r: TokenRow): TokenRecord => ({
  hash: r.hash,
  kind: r.kind as TokenKind,
  clientId: r.client_id,
  scopes: scopesOf(r.scopes),
  resource: r.resource,
  familyId: r.family_id,
  createdAt: new Date(r.created_ms),
  expiresAt: date(r.expires_ms),
  revokedAt: date(r.revoked_ms),
  label: r.label,
  lastUsedAt: date(r.last_used_ms),
  subject: r.subject ?? null,
});

export class SqliteAuthStore implements AuthStore {
  constructor(private readonly db: DatabaseSync) {
    migrateAuthTables(db);
  }

  async getClient(id: string): Promise<StoredClient | undefined> {
    const r = this.db.prepare("SELECT * FROM oauth_clients WHERE client_id = ?").get(id) as
      | { info: string; created_ms: number; revoked_ms: number | null }
      | undefined;
    return r && { info: JSON.parse(r.info) as OAuthClientInformationFull, createdAt: new Date(r.created_ms), revokedAt: date(r.revoked_ms) };
  }

  async saveClient(c: StoredClient): Promise<void> {
    this.db
      .prepare("INSERT OR REPLACE INTO oauth_clients (client_id, info, created_ms, revoked_ms) VALUES (?, ?, ?, ?)")
      .run(c.info.client_id, JSON.stringify(c.info), c.createdAt.getTime(), c.revokedAt?.getTime() ?? null);
  }

  async listClients(): Promise<StoredClient[]> {
    const rows = this.db.prepare("SELECT * FROM oauth_clients ORDER BY created_ms DESC").all() as unknown as {
      info: string;
      created_ms: number;
      revoked_ms: number | null;
    }[];
    return rows.map((r) => ({ info: JSON.parse(r.info), createdAt: new Date(r.created_ms), revokedAt: date(r.revoked_ms) }));
  }

  async revokeClient(id: string, at: Date): Promise<void> {
    this.db.prepare("UPDATE oauth_clients SET revoked_ms = ? WHERE client_id = ? AND revoked_ms IS NULL").run(at.getTime(), id);
  }

  async saveCode(c: AuthCodeRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO oauth_codes (hash, client_id, challenge, redirect_uri, scopes, resource, family_id, expires_ms, used_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(c.hash, c.clientId, c.codeChallenge, c.redirectUri, c.scopes.join(" "), c.resource, c.familyId, c.expiresAt.getTime(), c.usedAt?.getTime() ?? null);
  }

  async getCode(hash: string): Promise<AuthCodeRecord | undefined> {
    const r = this.db.prepare("SELECT * FROM oauth_codes WHERE hash = ?").get(hash) as
      | { hash: string; client_id: string; challenge: string; redirect_uri: string; scopes: string; resource: string; family_id: string; expires_ms: number; used_ms: number | null }
      | undefined;
    return (
      r && {
        hash: r.hash,
        clientId: r.client_id,
        codeChallenge: r.challenge,
        redirectUri: r.redirect_uri,
        scopes: scopesOf(r.scopes),
        resource: r.resource,
        familyId: r.family_id,
        expiresAt: new Date(r.expires_ms),
        usedAt: date(r.used_ms),
      }
    );
  }

  async consumeCode(hash: string, at: Date): Promise<boolean> {
    // One UPDATE with a guard: only the first caller flips used_ms.
    const res = this.db.prepare("UPDATE oauth_codes SET used_ms = ? WHERE hash = ? AND used_ms IS NULL").run(at.getTime(), hash);
    return Number(res.changes) === 1;
  }

  async saveToken(t: TokenRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO oauth_tokens (hash, kind, client_id, scopes, resource, family_id, created_ms, expires_ms, revoked_ms, label, last_used_ms, subject)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        t.hash,
        t.kind,
        t.clientId,
        t.scopes.join(" "),
        t.resource,
        t.familyId,
        t.createdAt.getTime(),
        t.expiresAt?.getTime() ?? null,
        t.revokedAt?.getTime() ?? null,
        t.label,
        t.lastUsedAt?.getTime() ?? null,
        t.subject ?? null,
      );
  }

  async getToken(hash: string): Promise<TokenRecord | undefined> {
    const r = this.db.prepare("SELECT * FROM oauth_tokens WHERE hash = ?").get(hash) as TokenRow | undefined;
    return r && toToken(r);
  }

  async touchToken(hash: string, at: Date): Promise<void> {
    this.db.prepare("UPDATE oauth_tokens SET last_used_ms = ? WHERE hash = ?").run(at.getTime(), hash);
  }

  async revokeToken(hash: string, at: Date): Promise<void> {
    this.db.prepare("UPDATE oauth_tokens SET revoked_ms = ? WHERE hash = ? AND revoked_ms IS NULL").run(at.getTime(), hash);
  }

  async revokeFamily(familyId: string, at: Date): Promise<void> {
    this.db.prepare("UPDATE oauth_tokens SET revoked_ms = ? WHERE family_id = ? AND revoked_ms IS NULL").run(at.getTime(), familyId);
  }

  async revokeClientTokens(clientId: string, at: Date): Promise<void> {
    this.db.prepare("UPDATE oauth_tokens SET revoked_ms = ? WHERE client_id = ? AND revoked_ms IS NULL").run(at.getTime(), clientId);
  }

  async listDeviceTokens(): Promise<TokenRecord[]> {
    const rows = this.db
      .prepare("SELECT * FROM oauth_tokens WHERE kind IN ('device', 'network') ORDER BY created_ms DESC")
      .all() as unknown as TokenRow[];
    return rows.map(toToken);
  }

  async findNetworkGrant(subject: string): Promise<TokenRecord | undefined> {
    const r = this.db
      .prepare("SELECT * FROM oauth_tokens WHERE kind = 'network' AND subject = ? AND revoked_ms IS NULL")
      .get(subject) as TokenRow | undefined;
    return r && toToken(r);
  }
}
