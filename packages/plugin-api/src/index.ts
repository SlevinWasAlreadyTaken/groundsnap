/**
 * @groundsnap/plugin-api: the contract between the server and its plugins (adapters), plus helpers
 * plugins share. A plugin depends on this package and on @groundsnap/core, never on the server.
 * The contract test kit is a separate entry: @groundsnap/plugin-api/testing.
 */
export * from "./contract.js";
export * from "./oauth-connect.js";
export * from "./secrets.js";
