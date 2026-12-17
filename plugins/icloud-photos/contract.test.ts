import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginContract } from "@groundsnap/plugin-api/testing";
import plugin from "./index.js";

// A folder laid out like icloudpd's (YYYY/MM/DD), with one photo on the case's day in 2020.
const root = mkdtempSync(join(tmpdir(), "icloudpd-contract-"));
mkdirSync(join(root, "2020", "12", "18"), { recursive: true });
writeFileSync(join(root, "2020", "12", "18", "IMG_0001.JPG"), "fake");

pluginContract(plugin, {
  cases: [
    { name: "a photo taken on this day in 2020", options: { directory: root }, now: new Date(2026, 11, 18, 12).toISOString() },
    { name: "no photo on this day", options: { directory: root }, now: new Date(2026, 5, 1, 12).toISOString(), expectData: false },
  ],
  invalidOptions: [{ directory: "" }, { perYear: 0 }, { linkHours: 0 }],
  failure: { options: { directory: join(root, "missing") } },
});
