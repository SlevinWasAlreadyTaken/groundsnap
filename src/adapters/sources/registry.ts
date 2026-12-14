/**
 * Source plugin point: one factory per source kind. A new kind (Google API,
 * CalDAV, Strava...) is a new adapter plus one line here.
 */
import type { CalendarSource } from "../../core/ports.js";
import type { SourceConfig } from "../../config.js";
import { IcsCalendarSource } from "./ics-source.js";

type Factory = (cfg: SourceConfig) => CalendarSource;

const factories: Record<SourceConfig["kind"], Factory> = {
  ics: (cfg) => new IcsCalendarSource({ id: cfg.id, label: cfg.label, ...(cfg.color ? { color: cfg.color } : {}) }, cfg.url),
};

export function buildSources(configs: SourceConfig[]): CalendarSource[] {
  return configs.map((cfg) => factories[cfg.kind](cfg));
}
