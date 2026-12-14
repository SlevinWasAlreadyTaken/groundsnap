/** PluginStore adapters: a small key-value store per feed instance (refresh tokens, sign-in states). */
import type { DatabaseSync } from "node:sqlite";
import type { PluginStore } from "../../plugins/types.js";

export class InMemoryPluginStore implements PluginStore {
  private readonly values = new Map<string, string>();
  async get(key: string) {
    return this.values.get(key);
  }
  async set(key: string, value: string) {
    this.values.set(key, value);
  }
  async delete(key: string) {
    this.values.delete(key);
  }
}

export class SqlitePluginStore implements PluginStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly namespace: string,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS plugin_kv (
      namespace TEXT NOT NULL,
      key       TEXT NOT NULL,
      value     TEXT NOT NULL,
      PRIMARY KEY (namespace, key)
    )`);
  }
  async get(key: string) {
    const row = this.db.prepare("SELECT value FROM plugin_kv WHERE namespace = ? AND key = ?").get(this.namespace, key) as
      | { value: string }
      | undefined;
    return row?.value;
  }
  async set(key: string, value: string) {
    this.db
      .prepare("INSERT INTO plugin_kv (namespace, key, value) VALUES (?, ?, ?) ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value")
      .run(this.namespace, key, value);
  }
  async delete(key: string) {
    this.db.prepare("DELETE FROM plugin_kv WHERE namespace = ? AND key = ?").run(this.namespace, key);
  }
}
