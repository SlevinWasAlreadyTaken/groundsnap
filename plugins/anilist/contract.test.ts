import { readFileSync } from "node:fs";
import { fakeFetch, pluginContract } from "@groundsnap/plugin-api/testing";
import plugin from "./index.js";

const json = readFileSync(new URL("./fixtures/anilist.json", import.meta.url), "utf8");

pluginContract(plugin, {
  cases: [
    {
      name: "a public watch list",
      options: { user: "someone" },
      now: "2026-12-15T08:00:00Z",
      fetch: fakeFetch({ "https://graphql.anilist.co": () => new Response(json, { headers: { "content-type": "application/json" } }) }),
    },
  ],
  invalidOptions: [{}, { user: "x" }, { user: "someone", statuses: [] }],
  failure: { options: { user: "someone" } },
});
