import { readFileSync } from "node:fs";
import { fakeFetch, pluginContract } from "@groundsnap/plugin-api/testing";
import plugin from "./index.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const options = { url: "http://alertmanager:9093" };

pluginContract(plugin, {
  cases: [
    {
      name: "pull, with a firing webhook payload",
      options,
      fetch: fakeFetch({ "http://alertmanager:9093/api/v2/alerts*": () => new Response(fixture("alertmanager-alerts.json")) }),
      webhook: { body: JSON.parse(fixture("alertmanager-webhook-firing.json")) },
    },
    { name: "push only (no url)", options: {}, expectData: false, webhook: { body: JSON.parse(fixture("alertmanager-webhook-resolved.json")) } },
  ],
  invalidOptions: [{ url: "ftp://alertmanager" }, { url: "not a url" }],
  badWebhook: { alerts: "nope" },
  failure: { options: { ...options, token: "am-secret-token" }, secrets: ["am-secret-token"] },
});
