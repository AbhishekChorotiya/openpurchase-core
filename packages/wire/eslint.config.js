// ESLint config for @openpurchase/hyperswitch-wire: base rules plus platform-neutral restrictions.
import { createConfig, platformNeutral } from "@repo/eslint-config";

export default [
  ...createConfig({ tsconfigRootDir: import.meta.dirname }),
  { files: ["src/**/*.ts"], ...platformNeutral },
  {
    // The spec check compares the raw wire types and the endpoints, and nothing else of core.
    files: ["src/**/*.ts"],
    rules: { "openpurchase/core-entries": ["error", { entries: ["api", "api/wire/*"] }] },
  },
];
