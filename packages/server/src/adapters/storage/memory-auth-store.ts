/** In-memory AuthStore for tests. */
import type { AuthCodeRecord, AuthStore, StoredClient, TokenRecord } from "../../auth/store.js";

export class InMemoryAuthStore implements AuthStore {
  readonly clients = new Map<string, StoredClient>();
  readonly codes = new Map<string, AuthCodeRecord>();
  readonly tokens = new Map<string, TokenRecord>();

  async getClient(id: string) {
    return this.clients.get(id);
  }
  async saveClient(c: StoredClient) {
    this.clients.set(c.info.client_id, c);
  }
  async listClients() {
    return [...this.clients.values()];
  }
  async revokeClient(id: string, at: Date) {
    const c = this.clients.get(id);
    if (c && !c.revokedAt) c.revokedAt = at;
  }

  async saveCode(c: AuthCodeRecord) {
    this.codes.set(c.hash, { ...c });
  }
  async getCode(hash: string) {
    return this.codes.get(hash);
  }
  async consumeCode(hash: string, at: Date) {
    const c = this.codes.get(hash);
    if (!c || c.usedAt) return false;
    c.usedAt = at;
    return true;
  }

  async saveToken(t: TokenRecord) {
    this.tokens.set(t.hash, { ...t });
  }
  async getToken(hash: string) {
    return this.tokens.get(hash);
  }
  async touchToken(hash: string, at: Date) {
    const t = this.tokens.get(hash);
    if (t) t.lastUsedAt = at;
  }
  async revokeToken(hash: string, at: Date) {
    const t = this.tokens.get(hash);
    if (t && !t.revokedAt) t.revokedAt = at;
  }
  async revokeFamily(familyId: string, at: Date) {
    for (const t of this.tokens.values()) if (t.familyId === familyId && !t.revokedAt) t.revokedAt = at;
  }
  async revokeClientTokens(clientId: string, at: Date) {
    for (const t of this.tokens.values()) if (t.clientId === clientId && !t.revokedAt) t.revokedAt = at;
  }
  async listDeviceTokens() {
    return [...this.tokens.values()].filter((t) => t.kind === "device" || t.kind === "tailnet").reverse();
  }
  async findTailnetGrant(subject: string) {
    return [...this.tokens.values()].find((t) => t.kind === "tailnet" && t.subject === subject && !t.revokedAt);
  }
}
