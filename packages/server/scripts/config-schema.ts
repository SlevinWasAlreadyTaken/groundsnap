/**
 * Writes the JSON Schema of a configuration document to config/groundsnap.schema.json, for editors
 * (yaml-language-server) and CI. A test fails if the committed file is out of date.
 *   npm run config:schema
 */
import { writeFileSync } from "node:fs";
import { configJsonSchema } from "../src/config.js";

const target = new URL("../../../config/groundsnap.schema.json", import.meta.url);
writeFileSync(target, JSON.stringify(configJsonSchema(), null, 2) + "\n");
console.log(`wrote ${target.pathname}`);
