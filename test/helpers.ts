import { readFileSync } from "node:fs";
import { IcsCalendarSource } from "../src/adapters/sources/ics-source.js";
import type { Clock } from "../src/core/ports.js";

export const fixedClock = (iso: string): Clock => ({ now: () => new Date(iso) });

export const fixtureSource = (id: string, file: string) =>
  new IcsCalendarSource({ id, label: id }, `fixture:${file}`, async () =>
    readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8"),
  );
