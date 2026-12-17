import { defineConfig } from "vitest/config";

// Workspace packages resolve to their TypeScript sources through the "groundsnap-source" condition,
// so tests need no build.
const resolve = { conditions: ["groundsnap-source", "module", "node", "development"] };

export default defineConfig({
  test: {
    projects: [
      {
        resolve,
        ssr: { resolve: { conditions: resolve.conditions, externalConditions: ["groundsnap-source"] } },
        test: { name: "contract", include: ["plugins/*/contract.test.ts"] },
      },
      {
        resolve,
        ssr: { resolve: { conditions: resolve.conditions, externalConditions: ["groundsnap-source"] } },
        test: { name: "unit", include: ["packages/*/test/**/*.test.ts", "plugins/*/*.test.ts"], exclude: ["plugins/*/contract.test.ts", "**/node_modules/**"] },
      },
    ],
  },
});
