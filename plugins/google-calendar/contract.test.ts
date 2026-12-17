import { readFileSync } from "node:fs";
import { fakeFetch, pluginContract } from "@groundsnap/plugin-api/testing";
import plugin from "./index.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const options = { clientId: "google-client-id.apps.example", clientSecret: "google-client-secret-xyz" };
const EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events?";

pluginContract(plugin, {
  cases: [
    {
      name: "connected, two pages of events",
      options,
      now: "2026-12-15T08:00:00Z",
      store: { refresh_token: "1//refresh" },
      fetch: fakeFetch({
        "https://oauth2.googleapis.com/token": () => Response.json({ access_token: "ya-1", expires_in: 3599 }),
        [EVENTS + "*"]: (req) =>
          new Response(fixture(new URL(req.url).searchParams.get("pageToken") === "page2" ? "google-events-page2.json" : "google-events-page1.json")),
      }),
    },
  ],
  invalidOptions: [{}, { clientId: "short", clientSecret: "google-client-secret-xyz" }],
  failure: { options, store: { refresh_token: "1//refresh" }, secrets: [options.clientSecret, "1//refresh"] },
});
