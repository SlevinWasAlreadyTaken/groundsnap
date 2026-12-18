/**
 * Validates a configuration without starting the server: npm run config:check -- [path]
 * Checks every document and resolves every secret reference (env and files must be present).
 */
import { buildAppConfig, parseDocuments, readConfigFiles } from "../src/config.js";

const path = process.argv[2] ?? process.env.GROUNDSNAP_CONFIG ?? "config/groundsnap.yaml";
try {
  const config = buildAppConfig(parseDocuments(readConfigFiles(path)));
  console.log(
    `ok: ${path}: ${config.sources.length + config.calendarPlugins.length} calendars, ${config.feeds.length} feeds, ` +
      `network access ${config.network ? config.network.identity.kind : "off"}`,
  );
} catch (err) {
  console.error(`invalid: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
