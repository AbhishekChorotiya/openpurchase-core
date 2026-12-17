// ESLint config for @openpurchase/core: base rules, platform-neutral restrictions, layer boundaries.
import { boundaries, createConfig, platformNeutral } from "@repo/eslint-config";

// The lower layers and what each may import (itself always). No cycle between layers: `errors` imports nothing, `domain` and
// `public` sit above `lib` and `errors`, and `public` re-exports `domain` types, never the other way round.
// `lib` and `ports` use each other's leaf modules (`lib/async` takes `ports/clock`, `ports/next-action-presenter` takes `lib/sensitive`).
const lowerEdges = {
  errors: [],
  lib: ["errors", "ports"],
  ports: ["lib", "errors"],
  domain: ["errors", "lib"],
  public: ["errors", "domain"],
};
const lowerLayers = Object.keys(lowerEdges);

export default [
  ...createConfig({ tsconfigRootDir: import.meta.dirname }),
  { files: ["src/**/*.ts"], ...platformNeutral },
  {
    // Anti-corruption layer: only `src/api` knows the backend's wire format.
    files: ["src/**/*.ts"],
    ignores: ["src/api/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/api/wire", "**/api/wire/*"],
              message: "Only src/api may use wire types; use domain types (doc 28 §2).",
            },
          ],
        },
      ],
    },
  },
  boundaries({
    rootPath: import.meta.dirname,
    elements: {
      public: "src/public",
      errors: "src/errors",
      lib: "src/lib",
      ports: "src/ports",
      domain: "src/domain",
      forms: "src/forms",
      "field-config": "src/field-config",
      api: "src/api",
      telemetry: "src/telemetry",
      session: "src/session",
    },
    rules: {
      ...Object.fromEntries(
        Object.entries(lowerEdges).map(([layer, below]) => [layer, [layer, ...below]]),
      ),
      forms: ["lib", "errors", "domain"],
      "field-config": ["lib", "errors", "domain", "forms"],
      api: [...lowerLayers, "forms"],
      telemetry: ["lib", "ports", "errors"],
      session: [...lowerLayers, "api", "forms", "field-config", "telemetry"],
    },
  }),
];
