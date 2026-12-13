// ESLint config for @openpurchase/core: base rules, platform-neutral restrictions, layer boundaries.
import { boundaries, createConfig, platformNeutral } from "@repo/eslint-config";

const lowerLayers = ["public", "errors", "lib", "ports", "domain"];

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
  {
    // The entry's own surface test imports the entry on purpose.
    files: ["src/public/public-types.test.ts"],
    rules: { "openpurchase/no-relative-index-import": "off" },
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
      ...Object.fromEntries(lowerLayers.map((layer) => [layer, lowerLayers])),
      forms: ["lib", "errors", "domain"],
      "field-config": ["lib", "errors", "domain", "forms"],
      api: [...lowerLayers, "forms"],
      telemetry: ["lib", "ports", "errors"],
      session: [...lowerLayers, "api", "forms", "field-config", "telemetry"],
    },
    policies: [
      {
        // Type-only: TelemetryTransportPort's TelemetryBatch shape adds no runtime dependency on telemetry.
        from: { element: { type: "ports" } },
        allow: {
          to: { element: { type: "telemetry" } },
          dependency: { kind: "type" },
        },
      },
    ],
  }),
];
