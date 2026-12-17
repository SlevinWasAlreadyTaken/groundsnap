import { readFileSync } from "node:fs";
import { fakeFetch, pluginContract } from "@groundsnap/plugin-api/testing";
import plugin from "./index.js";

const xml = readFileSync(new URL("./fixtures/youtube.xml", import.meta.url), "utf8");
const CHANNEL = "UCaaaaaaaaaaaaaaaaaaaaaa";
const FEED = "https://www.youtube.com/feeds/videos.xml?channel_id=";

pluginContract(plugin, {
  cases: [
    { name: "one channel", options: { channels: [CHANNEL] }, fetch: fakeFetch({ [FEED + CHANNEL]: new Response(xml) }) },
    {
      name: "one dead channel among live ones",
      options: { channels: [CHANNEL, "UCbbbbbbbbbbbbbbbbbbbbbb"], perChannel: 1 },
      fetch: fakeFetch({ [FEED + CHANNEL]: new Response(xml), [FEED + "*"]: new Response("gone", { status: 404 }) }),
    },
  ],
  invalidOptions: [{}, { channels: [] }, { channels: ["not-a-channel"] }, { channels: [CHANNEL], perChannel: 99 }],
  failure: { options: { channels: [CHANNEL] } },
});
