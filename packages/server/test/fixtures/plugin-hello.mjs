// A minimal community plugin, as docs/plugins.md describes it (plain JavaScript, no build step).
import { z } from "zod";

export default {
  apiVersion: 1,
  id: "hello",
  name: "Hello",
  description: "Says hello.",
  domain: "media",
  defaultRefreshMinutes: 60,
  options: z.object({ name: z.string() }),
  createSource(instance) {
    return {
      descriptor: { id: instance.id, label: instance.label, plugin: "hello", domain: "media", refreshMinutes: instance.refreshMinutes },
      async fetchItems() {
        return [{ id: "hello", kind: "note", title: `Hello, ${instance.options.name}` }];
      },
    };
  },
};
