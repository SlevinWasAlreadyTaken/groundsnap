import { readFileSync } from "node:fs";
import { fakeFetch, pluginContract } from "@groundsnap/plugin-api/testing";
import plugin from "./index.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const options = { clientId: "spotify-client-id", clientSecret: "spotify-client-secret" };
const token = () => Response.json({ access_token: "at-1", expires_in: 3600 });

pluginContract(plugin, {
  cases: [
    {
      name: "connected, music playing",
      options,
      store: { refresh_token: "rt-1" },
      fetch: fakeFetch({
        "https://accounts.spotify.com/api/token": token,
        "https://api.spotify.com/v1/me/player/currently-playing": () => new Response(fixture("spotify-current.json")),
        "https://api.spotify.com/v1/me/player/recently-played*": () => new Response(fixture("spotify-recent.json")),
      }),
    },
  ],
  invalidOptions: [{}, { clientId: "short", clientSecret: "spotify-client-secret" }],
  failure: { options, store: { refresh_token: "rt-1" }, secrets: [options.clientSecret, "rt-1"] },
});
