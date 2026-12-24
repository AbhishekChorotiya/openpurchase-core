// ESLint config for @openpurchase/core: base rules, platform-neutral restrictions, layer boundaries.
import { boundaries, createConfig, platformNeutral } from "@repo/eslint-config";

// The lower layers and what each may import (itself always). No cycle between layers: `errors` imports nothing, `domain` and
// `public` sit above `lib` and `errors`, and `public` re-exports `domain` types, never the other way round.
// `ports` types its interfaces with `lib` (results, sensitive values) and `domain` (card validation codes); `runtime` holds what runs on a port (time, ids, transition tables).
const lowerEdges = {
  errors: [],
  lib: ["errors"],
  ports: ["lib", "errors", "domain"],
  runtime: ["ports"],
  domain: ["errors", "lib"],
  public: ["errors", "domain"],
};
const lowerLayers = Object.keys(lowerEdges);

export default [
  ...createConfig({ tsconfigRootDir: import.meta.dirname }),
  { files: ["src/**/*.ts"], ...platformNeutral },
  {
    // Anti-corruption layer (doc 28 §2): only the code that reads or writes the backend's format (`api/wire`, the readers,
    // the request builders and the method registries) knows the wire types, and only `api/wire` exports them. Everything
    // else, the rest of `api` included, takes the SDK's own types.
    files: ["src/**/*.ts"],
    rules: {
      "openpurchase/no-wire-type-leak": [
        "error",
        {
          allowedFiles: ["src/api/{wire,readers,requests,methods}/**"],
          wireFiles: ["src/api/wire/**"],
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
      runtime: "src/runtime",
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
