// Shared ESLint config: base rules, platform-neutral restrictions, and layer boundaries.
import { fileURLToPath } from "node:url";

import js from "@eslint/js";
import { configs as openpurchaseConfigs } from "@repo/eslint-plugin";
import { defineConfig, globalIgnores } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import boundariesPlugin from "eslint-plugin-boundaries";
import unicorn from "eslint-plugin-unicorn";
import globals from "globals";
import tseslint from "typescript-eslint";

const enumBan = {
  selector: "TSEnumDeclaration",
  message: "Use a string-literal union instead of an enum (doc 04 §1).",
};
const defaultExportBan = {
  selector: "ExportDefaultDeclaration",
  message: "Use named exports (doc 04 §1).",
};

export const allowDefaultExport = { "no-restricted-syntax": ["error", enumBan] };

const namingConvention = [
  "error",
  {
    selector: "default",
    format: ["camelCase"],
    leadingUnderscore: "forbid",
    trailingUnderscore: "forbid",
  },
  { selector: "import", format: null },
  { selector: "typeLike", format: ["PascalCase"] },
  { selector: "variable", modifiers: ["const", "global"], format: ["camelCase", "UPPER_CASE"] },
  {
    selector: "variable",
    types: ["boolean"],
    format: ["PascalCase"],
    prefix: ["is", "has", "can", "should", "did", "will"],
  },
  // Wire objects, headers and code maps keep their external spelling.
  { selector: ["objectLiteralProperty", "typeProperty"], format: null },
];

// File categories that are not exceptions (ADR-043): tests and fixtures are not shipped and negative type tests need `@ts-expect-error`.
// Fixtures are test data (`*.fixtures.*`); `openpurchase/no-fixture-import` keeps runtime code from importing them.
// `*.test-d.ts` are type tests.
const testFiles = ["**/*.test.{ts,tsx}", "**/*.fixtures.{ts,tsx}", "**/*.test-d.ts"];

// React components are PascalCase functions: the base convention plus `function` and PascalCase consts.
const reactNamingConvention = namingConvention.flatMap((entry) => {
  if (typeof entry === "string") return [entry];
  if (entry.selector === "typeLike") {
    return [entry, { selector: "function", format: ["camelCase", "PascalCase"] }];
  }
  if (Array.isArray(entry.modifiers) && entry.modifiers.includes("global")) {
    return [{ ...entry, modifiers: ["const"], format: ["camelCase", "PascalCase", "UPPER_CASE"] }];
  }
  return [entry];
});

// React rules: hooks rules on `files`, the PascalCase naming override on `namingFiles` (default: `files`).
// `reactHooks` is the `eslint-plugin-react-hooks` module: core does not depend on it.
export function reactConfig({ files, namingFiles = files, reactHooks }) {
  return [
    {
      files,
      plugins: { "react-hooks": reactHooks },
      rules: reactHooks.configs.recommended.rules,
    },
    {
      files: namingFiles,
      rules: { "@typescript-eslint/naming-convention": reactNamingConvention },
    },
  ];
}

export function createConfig({ tsconfigRootDir }) {
  return defineConfig(
    globalIgnores(["**/dist/", "**/coverage/", "**/.turbo/"]),
    js.configs.recommended,
    tseslint.configs.strictTypeChecked,
    tseslint.configs.stylisticTypeChecked,
    openpurchaseConfigs.recommended,
    {
      // Directives never take effect, so a blanket `eslint-disable` cannot hide `openpurchase/no-eslint-directives` (ADR-043).
      linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "off" },
      languageOptions: {
        parserOptions: { projectService: true, tsconfigRootDir },
      },
      plugins: { unicorn },
      rules: {
        "@typescript-eslint/ban-ts-comment": [
          "error",
          { "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true, "ts-check": true },
        ],
        "@typescript-eslint/naming-convention": namingConvention,
        "@typescript-eslint/consistent-type-imports": [
          "error",
          { fixStyle: "inline-type-imports" },
        ],
        "@typescript-eslint/consistent-type-exports": "error",
        "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
        // Abort handling rejects with `signal.reason` (typed unknown), as fetch does.
        "@typescript-eslint/prefer-promise-reject-errors": [
          "error",
          { allowThrowingUnknown: true },
        ],
        "unicorn/filename-case": ["error", { case: "kebabCase" }],
        "no-restricted-syntax": ["error", enumBan, defaultExportBan],
      },
    },
    {
      // Shipped and support code. Type information exists for TypeScript sources only (not ambient declarations or config files).
      // Tests and fixtures are a category (see `testFiles`): negative tests pass wrong types on purpose.
      files: ["**/*.{ts,tsx}"],
      ignores: [...testFiles, "**/*.d.ts", "**/*.config.ts"],
      rules: { "openpurchase/no-unsound-assertion": "error" },
    },
    {
      files: testFiles,
      rules: {
        "@typescript-eslint/ban-ts-comment": [
          "error",
          {
            "ts-expect-error": "allow-with-description",
            "ts-ignore": true,
            "ts-nocheck": true,
            "ts-check": true,
          },
        ],
        // Tests assign `innerHTML` to hydrate server output; every other sink stays banned.
        "openpurchase/no-html-sinks": ["error", { allowedSinks: ["htmlProperty"] }],
      },
    },
    {
      // Ambient declarations name platform globals we do not choose (`__OP_FLAG__`); every other name keeps its format.
      files: ["**/*.d.ts"],
      extends: [tseslint.configs.disableTypeChecked],
      rules: {
        "@typescript-eslint/naming-convention": [
          "error",
          { selector: "variable", format: null },
          ...namingConvention.filter(
            (entry) => typeof entry !== "string" && entry.selector !== "variable",
          ),
        ],
      },
    },
    {
      // Config files must export their config by default; the enum ban stays. The naming rule keeps its name formats and
      // drops only the selector that needs types, which `disableTypeChecked` removes for these files. ESLint rule visitors
      // are methods named after ESTree nodes (`CallExpression`), which we do not choose.
      files: ["**/*.js", "**/*.config.ts"],
      extends: [tseslint.configs.disableTypeChecked],
      languageOptions: { globals: globals.node },
      rules: {
        "no-restricted-syntax": ["error", enumBan],
        "@typescript-eslint/naming-convention": [
          ...namingConvention.filter(
            (entry) => typeof entry === "string" || entry.types === undefined,
          ),
          { selector: "objectLiteralMethod", format: null },
        ],
      },
    },
    prettier,
  );
}

export const platformNeutral = {
  rules: {
    "no-restricted-globals": [
      "error",
      ...[
        "window",
        "document",
        "navigator",
        "location",
        "fetch",
        "localStorage",
        "sessionStorage",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "crypto",
        "performance",
        "console",
      ].map((name) => ({ name, message: "Core is platform-neutral: use a port (doc 17 §3)." })),
    ],
    "no-restricted-properties": [
      "error",
      { object: "Date", property: "now", message: "Use ClockPort.now() (doc 18 §1)." },
      { object: "Math", property: "random", message: "Use RandomPort (doc 18 §1)." },
    ],
    "no-restricted-syntax": [
      "error",
      enumBan,
      defaultExportBan,
      {
        selector: "NewExpression[callee.name='Date'][arguments.length=0]",
        message: "Use ClockPort.now() (doc 18 §1).",
      },
    ],
  },
};

// eslint-module-utils loads a resolver by package name or path.
const importResolver = fileURLToPath(import.meta.resolve("./import-resolver.js"));

// Which element may import which; files import the defining module, never a barrel (the plugin's `no-relative-index-import` guards that).
export function boundaries({ rootPath, elements, rules, ...rest }) {
  if ("policies" in rest) {
    throw new Error("boundaries() takes no policies: change the areas instead (ADR-043).");
  }
  return {
    files: ["**/*.{ts,tsx}"],
    plugins: { boundaries: boundariesPlugin },
    settings: {
      "boundaries/root-path": rootPath,
      "boundaries/elements": Object.entries(elements).map(([type, pattern]) => ({
        type,
        pattern,
        partialMatch: false,
      })),
      "import/resolver": { [importResolver]: {} },
      "boundaries/legacy-warnings": false,
    },
    rules: {
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          checkUnknownLocals: true,
          policies: Object.entries(rules).map(([from, to]) => ({
            from: { element: { type: from } },
            allow: { to: { element: { type: [...to] } } },
          })),
        },
      ],
    },
  };
}
