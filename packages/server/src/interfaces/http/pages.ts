/**
 * Server-rendered pages for the owner: OAuth consent and the admin page.
 * No JavaScript, no external assets; everything user-provided is escaped.
 */
import type { PendingAuthorization } from "../../auth/provider.js";
import { SCOPES, type Scope } from "../../auth/scopes.js";
import type { StoredClient, TokenRecord } from "../../auth/store.js";
import type { AuditEntry } from "@groundsnap/core";

export const esc = (value: unknown): string =>
  String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; background: #F6F5F0; color: #0F1E2E; }
  main { max-width: 760px; margin: 40px auto; padding: 0 20px; }
  h1 { font-size: 26px; margin: 0 0 8px; } h2 { font-size: 19px; margin: 32px 0 8px; }
  .card { background: #fff; border: 1px solid #D5DDD9; border-radius: 12px; padding: 20px 24px; margin: 16px 0; }
  .muted { color: #5A6B7B; font-size: 14px; }
  label { display: block; margin: 6px 0; }
  input[type=password], input[type=text] { font: inherit; padding: 8px 10px; border: 1px solid #B8C4BF; border-radius: 8px; width: 100%; box-sizing: border-box; }
  button { font: inherit; padding: 8px 16px; border-radius: 8px; border: 1px solid #1F7A6C; background: #1F7A6C; color: #fff; cursor: pointer; }
  button.secondary { background: #fff; color: #1F7A6C; }
  button.danger { background: #fff; color: #A3261C; border-color: #A3261C; padding: 4px 10px; font-size: 14px; }
  .row { display: flex; gap: 12px; margin-top: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; } td, th { text-align: left; padding: 6px 4px; border-bottom: 1px solid #E5EBE8; vertical-align: top; }
  code.token { display: block; word-break: break-all; background: #0F1E2E; color: #F6F5F0; padding: 12px; border-radius: 8px; }
  .revoked { color: #8A949E; text-decoration: line-through; }
`;

export function layout(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · GroundSnap</title>
<style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}

const scopeBoxes = (scopes: readonly Scope[], checked: boolean) =>
  scopes
    .map(
      (s) =>
        `<label><input type="checkbox" name="scope" value="${esc(s)}"${checked ? " checked" : ""}> <b>${esc(s)}</b> <span class="muted">${esc(SCOPES[s])}</span></label>`,
    )
    .join("");

export function consentPage(p: PendingAuthorization, ownerLoggedIn: boolean, error?: string): string {
  const name = p.client.client_name || "An unnamed application";
  const host = new URL(p.params.redirectUri).host || p.params.redirectUri;
  return layout(
    "Allow access?",
    `<h1>${esc(name)} wants to read your data</h1>
<p class="muted">After you answer, your browser goes back to <b>${esc(host)}</b>. Access is read-only, logged, and you can revoke it at any time from the admin page.</p>
${error ? `<p style="color:#A3261C">${esc(error)}</p>` : ""}
<form method="post" action="/consent" class="card">
  <input type="hidden" name="request_id" value="${esc(p.id)}">
  <p><b>What it may read</b> <span class="muted">(untick to narrow)</span></p>
  ${scopeBoxes(p.requestedScopes, true)}
  ${ownerLoggedIn ? "" : `<p><label>Owner password<input type="password" name="password" autocomplete="current-password" required></label></p>`}
  <div class="row">
    <button type="submit" name="decision" value="approve">Allow</button>
    <button type="submit" name="decision" value="deny" class="secondary" formnovalidate>Deny</button>
  </div>
</form>`,
  );
}

export function loginPage(error?: string): string {
  return layout(
    "Sign in",
    `<h1>GroundSnap admin</h1>
${error ? `<p style="color:#A3261C">${esc(error)}</p>` : ""}
<form method="post" action="/admin/login" class="card">
  <label>Owner password<input type="password" name="password" autocomplete="current-password" required autofocus></label>
  <div class="row"><button type="submit">Sign in</button></div>
</form>`,
  );
}

const when = (d: Date | null) => (d ? esc(d.toISOString().replace("T", " ").slice(0, 16)) : "never");

export interface AdminView {
  clients: StoredClient[];
  devices: TokenRecord[];
  audit: AuditEntry[];
  feeds?: FeedRow[];
  newDeviceToken?: { label: string; token: string };
  /** A form error to show, e.g. an unknown device id. */
  error?: string;
  /** The network identity adapter, when the network listener is on. */
  network?: { label: string; idLabel: string; knownIds?: string[] };
}

export interface FeedRow {
  id: string;
  label: string;
  plugin: string;
  domain: string;
  lastSuccessAt: string | null;
  lastError: string | null;
  webhookUrl?: string;
  setup?: { connected: boolean; detail?: string };
}

const isoWhen = (iso: string | null) => (iso ? esc(iso.replace("T", " ").slice(0, 16)) : "never");

export function adminPage(v: AdminView, allScopes: readonly Scope[]): string {
  const clients = v.clients.length
    ? `<table><tr><th>Client</th><th>Registered</th><th></th></tr>${v.clients
        .map(
          (c) => `<tr class="${c.revokedAt ? "revoked" : ""}"><td><b>${esc(c.info.client_name || c.info.client_id)}</b><br><span class="muted">${esc(
            (c.info.redirect_uris ?? []).join(", "),
          )}</span></td><td>${when(c.createdAt)}</td><td>${
            c.revokedAt
              ? "revoked"
              : `<form method="post" action="/admin/clients/${encodeURIComponent(c.info.client_id)}/revoke"><button class="danger">Revoke</button></form>`
          }</td></tr>`,
        )
        .join("")}</table>`
    : `<p class="muted">No application has connected yet. In Claude, add this server as a custom connector to start.</p>`;

  const devices = v.devices.length
    ? `<table><tr><th>Device</th><th>Scopes</th><th>Last used</th><th></th></tr>${v.devices
        .map(
          (d) => `<tr class="${d.revokedAt ? "revoked" : ""}"><td>${esc(d.label)}${
            d.kind === "network" ? `<br><span class="muted">Network: ${esc(d.subject ?? "")}</span>` : ""
          }</td><td>${esc(d.scopes.join(" "))}</td><td>${when(
            d.lastUsedAt,
          )}</td><td>${
            d.revokedAt
              ? "revoked"
              : `<form method="post" action="/admin/devices/${encodeURIComponent(d.clientId)}/revoke"><button class="danger">Revoke</button></form>`
          }</td></tr>`,
        )
        .join("")}</table>`
    : `<p class="muted">No device yet.</p>`;

  const fresh = v.newDeviceToken
    ? `<div class="card"><p><b>Token for ${esc(v.newDeviceToken.label)}</b>. Copy it now: it will not be shown again.</p><code class="token">${esc(
        v.newDeviceToken.token,
      )}</code></div>`
    : "";

  const audit = v.audit.length
    ? `<table><tr><th>When</th><th>Client</th><th>Action</th></tr>${v.audit
        .map((a) => `<tr><td>${when(a.at)}</td><td>${esc(a.clientId)}</td><td>${esc(a.action)} <span class="muted">${esc(a.detail ? JSON.stringify(a.detail) : "")}</span></td></tr>`)
        .join("")}</table>`
    : `<p class="muted">No call yet.</p>`;

  const feedRows = v.feeds ?? [];
  const feeds = feedRows.length
    ? `<table><tr><th>Source</th><th>Last sync</th><th>State</th></tr>${feedRows
        .map((f) => {
          const setup = f.setup
            ? f.setup.connected
              ? `<span class="muted">connected</span> · <a href="/plugins/${encodeURIComponent(f.id)}/connect">reconnect</a>${
                  f.setup.detail ? `<br><span class="muted">${esc(f.setup.detail)}</span>` : ""
                }`
              : `<a href="/plugins/${encodeURIComponent(f.id)}/connect"><b>Connect</b></a><br><span class="muted">${esc(f.setup.detail ?? "")}</span>`
            : "";
          const state = f.setup && !f.setup.connected ? "" : f.lastError ? `<span style="color:#A3261C">${esc(f.lastError)}</span>` : f.lastSuccessAt ? "ok" : "";
          const hook = f.webhookUrl ? `<br><span class="muted">Webhook: <code>POST ${esc(f.webhookUrl)}</code></span>` : "";
          return `<tr><td><b>${esc(f.label)}</b> <span class="muted">${esc(f.plugin)} · ${esc(f.domain)}</span>${hook}</td><td>${isoWhen(
            f.lastSuccessAt,
          )}</td><td>${[state, setup].filter(Boolean).join("<br>")}</td></tr>`;
        })
        .join("")}</table>
<form method="post" action="/admin/feeds/sync" style="margin-top:12px"><button class="secondary">Sync all now</button></form>`
    : `<p class="muted">Nothing configured yet. Add Calendar and Feed objects to the configuration (see docs/configuration.md and docs/setup/).</p>`;

  return layout(
    "Admin",
    `<h1>GroundSnap admin</h1>
<form method="post" action="/admin/logout" style="float:right;margin-top:-36px"><button class="secondary">Sign out</button></form>
<h2>Connected applications</h2><div class="card">${clients}</div>
<h2>Sources and feeds</h2><div class="card">${feeds}</div>
<h2>Devices</h2>
<p class="muted">For widgets and screens that cannot open a sign-in page, such as an iPhone widget or an e-ink display.</p>
${v.error ? `<div class="card"><p style="color:#A3261C">${esc(v.error)}</p></div>` : ""}
${fresh}
<div class="card">${devices}
<form method="post" action="/admin/devices" style="margin-top:16px">
  <h3>New device token</h3>
  <label>Device name<input type="text" name="label" placeholder="E-ink display" maxlength="80" required></label>
  ${scopeBoxes(allScopes, false).replace('value="widgets:read"', 'value="widgets:read" checked')}
  <div class="row"><button type="submit">Create token</button></div>
</form>
${
  v.network
    ? `<form method="post" action="/admin/network-devices" style="margin-top:16px">
  <h3>Allow a ${esc(v.network.label)} device (no token)</h3>
  <p class="muted">Requests on the network listener are identified by ${esc(v.network.label)}. Use this for widgets that cannot hold a secret.</p>
  <label>Device name<input type="text" name="label" placeholder="iPhone widgets" maxlength="80" required></label>
  <label>${esc(v.network.idLabel)}${
    v.network.knownIds
      ? `<select name="device" required>${v.network.knownIds.map((id) => `<option value="${esc(id)}">${esc(id)}</option>`).join("")}</select>`
      : `<input type="text" name="device" placeholder="you@example.com" maxlength="200" required>`
  }</label>
  ${scopeBoxes(allScopes, false).replace('value="widgets:read"', 'value="widgets:read" checked').replace('value="media:read"', 'value="media:read" checked')}
  <div class="row"><button type="submit">Allow</button></div>
</form>`
    : ""
}</form></div>
<h2>Recent calls</h2><div class="card">${audit}</div>`,
  );
}
