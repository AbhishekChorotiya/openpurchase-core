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

// The `@openpurchase/core/` subpaths a package may import; one core adds later is banned until listed here. The raw wire
// types are not one: the loader, express and wallet pages narrow the list, the spec check widens it (doc 28 §2).
const coreEntries = [
  "public",
  "domain",
  "ports",
  "lib",
  "runtime",
  "api",
  "session",
  "forms",
  // The pinned public field ids, for the check of a refreshed backend recording (ADR-061).
  "forms/recorded-write-paths.fixtures.json",
  "telemetry",
];

// Correctness and dead-code rules beyond the recommended sets. The last four are on for `.ts` already, not for `.js`.
const correctnessRules = [
  "array-callback-return",
  "default-case-last",
  "no-constructor-return",
  "no-extend-native",
  "no-implicit-coercion",
  "no-multi-assign",
  "no-new-wrappers",
  "no-proto",
  "no-return-assign",
  "no-self-compare",
  "no-sequences",
  "no-template-curly-in-string",
  "no-unmodified-loop-condition",
  "no-unreachable-loop",
  "no-useless-call",
  "no-useless-computed-key",
  "no-useless-concat",
  "no-useless-rename",
  "no-useless-return",
  "prefer-object-has-own",
  "radix",
  "no-var",
  "prefer-const",
  "prefer-rest-params",
  "prefer-spread",
];

// The closed list of abbreviations no name uses (doc 04 §1), with what each may stand for. Two words where one would often be
// wrong, which also keeps `--fix` from picking one.
const abbreviations = {
  acc: ["accumulator", "account"],
  arr: ["array"],
  attrs: ["attributes"],
  btn: ["button"],
  cb: ["callback"],
  cfg: ["config"],
  ctx: ["context"],
  curr: ["current"],
  dep: ["dependency"],
  deps: ["dependencies"],
  dir: ["direction", "directory"],
  doc: ["targetDocument", "documentText"],
  el: ["element"],
  elem: ["element"],
  evt: ["event"],
  fn: ["callback", "task"],
  idx: ["index"],
  msg: ["message"],
  num: ["number", "count"],
  obj: ["object"],
  opt: ["option"],
  opts: ["options"],
  prev: ["previous"],
  ret: ["result"],
  secs: ["seconds"],
  src: ["source"],
  str: ["text"],
  temp: ["temporary"],
  tmp: ["temporary"],
  val: ["value"],
  vars: ["variables"],
  win: ["pageWindow", "targetWindow"],
};
const replacements = Object.fromEntries(
  Object.entries(abbreviations).map(([short, words]) => [
    short,
    Object.fromEntries(words.map((word) => [word, true])),
  ]),
);

// Listed one by one, so a plugin upgrade switches nothing on by itself.
const unicornRules = [
  "consistent-date-clone",
  "error-message",
  "no-accessor-recursion",
  "no-await-in-promise-methods",
  "no-document-cookie",
  "no-duplicate-if-branches",
  "no-duplicate-logical-operands",
  "no-duplicate-set-values",
  "no-empty-file",
  "no-incomplete-accessor-override",
  "no-instanceof-builtins",
  "no-invalid-argument-count",
  "no-invalid-fetch-options",
  "no-invalid-remove-event-listener",
  "no-late-current-target-access",
  "no-mismatched-map-key",
  "no-multiple-promise-resolver-calls",
  "no-new-buffer",
  "no-single-promise-in-promise-methods",
  "no-static-only-class",
  "no-thenable",
  "no-this-assignment",
  "no-typeof-undefined",
  "no-unnecessary-await",
  "no-unreadable-iife",
  "no-unsafe-promise-all-settled-values",
  "no-unsafe-property-key",
  "no-unused-builtin-method-return",
  "no-useless-boolean-cast",
  "no-useless-coercion",
  "no-useless-collection-argument",
  "no-useless-concat",
  "no-useless-continue",
  "no-useless-else",
  "no-useless-fallback-in-spread",
  "no-useless-length-check",
  "no-useless-override",
  "no-useless-promise-resolve-reject",
  "no-useless-re-export",
  "no-useless-recursion",
  "no-useless-switch-case",
  "no-zero-fractions",
  "catch-error-name",
  "no-non-function-verb-prefix",
  "prefer-node-protocol",
  "prefer-number-properties",
  "prefer-optional-catch-binding",
  "require-module-specifiers",
  "require-number-to-fixed-digits-argument",
  "throw-new-error",
];

const errors = (rules) => Object.fromEntries(rules.map((rule) => [rule, "error"]));

// The rules `createConfig` adds to the recommended sets for every file. Each has a bad snippet in core's config test, so none
// can be dropped unnoticed.
export const ratchetRules = {
  ...errors(correctnessRules),
  ...errors(unicornRules.map((rule) => `unicorn/${rule}`)),
  // `== null` is the deliberate test for both null and undefined.
  eqeqeq: ["error", "always", { null: "ignore" }],
  "no-param-reassign": ["error", { props: false }],
  "max-nested-callbacks": ["error", 5],
  // Size and shape of one function (doc 03 §4). A `switch` counts once, so a transition table stays one function.
  complexity: ["error", { max: 20, variant: "modified" }],
  "max-depth": ["error", 4],
  "max-params": ["error", 4],
  "no-nested-ternary": "error",
  // A condition that repeats what a type guard already proved is reported too.
  "@typescript-eslint/no-unnecessary-condition": ["error", { checkTypePredicates: true }],
  // Names (doc 04). Only declared names and file names are checked: property names keep their external spelling.
  "unicorn/name-replacements": [
    "error",
    {
      extendDefaultReplacements: false,
      checkFilenames: true,
      checkProperties: false,
      replacements,
    },
  ],
  "unicorn/consistent-compound-words": ["error", { replacements: { payPal: "paypal" } }],
  "no-duplicate-imports": ["error", { allowSeparateTypeImports: true }],
  "@typescript-eslint/no-shadow": "error",
  // `import { type A }` alone still loads the module at run time.
  "@typescript-eslint/no-import-type-side-effects": "error",
  "@typescript-eslint/default-param-last": "error",
  "@typescript-eslint/prefer-readonly": "error",
  "@typescript-eslint/require-array-sort-compare": "error",
  "@typescript-eslint/switch-exhaustiveness-check": [
    "error",
    { considerDefaultExhaustiveForUnions: true, requireDefaultForNonUnion: true },
  ],
};

export const allowDefaultExport = { "no-restricted-syntax": ["error", enumBan] };

const booleanPrefixes = ["is", "has", "can", "should", "did", "will"];
// `unicorn/name-replacements` skips a name that is all upper case, so the words of a constant are held to its list here.
const abbreviatedWord = `(^|_)(${Object.keys(abbreviations).join("|").toUpperCase()})(_|$)`;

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
  {
    selector: "variable",
    modifiers: ["const", "global"],
    format: ["camelCase", "UPPER_CASE"],
    custom: { regex: abbreviatedWord, match: false },
  },
  {
    selector: "variable",
    types: ["boolean"],
    format: ["PascalCase"],
    prefix: booleanPrefixes,
  },
  {
    selector: ["parameter", "parameterProperty"],
    types: ["boolean"],
    format: ["PascalCase"],
    prefix: booleanPrefixes,
  },
  // A destructured name is its property's.
  { selector: "parameter", modifiers: ["destructured"], types: ["boolean"], format: null },
  // Wire objects, headers and code maps keep their external spelling.
  { selector: ["objectLiteralProperty", "typeProperty"], format: null },
];

// File categories that are not exceptions (ADR-043): tests and fixtures are not shipped and negative type tests need `@ts-expect-error`.
// Fixtures are test data (`*.fixtures.*`); `openpurchase/no-fixture-import` keeps runtime code from importing them.
// `*.test-d.ts` are type tests.
const testFiles = ["**/*.test.{ts,tsx}", "**/*.fixtures.{ts,tsx}", "**/*.test-d.ts"];
// Size limits also leave out the e2e specs and the script tests: a test file is as long as its cases.
const sizeExemptFiles = [...testFiles, "**/*.spec.ts", "**/*.test.js"];

// React components are PascalCase functions: the base convention plus `function` and PascalCase consts. `UPPER_CASE` stays
// for module constants.
const reactNamingConvention = namingConvention.flatMap((entry) => {
  if (typeof entry === "string") return [entry];
  if (entry.selector === "typeLike") {
    return [entry, { selector: "function", format: ["camelCase", "PascalCase"] }];
  }
  if (Array.isArray(entry.modifiers) && entry.modifiers.includes("global")) {
    return [
      { selector: "variable", modifiers: ["const"], format: ["camelCase", "PascalCase"] },
      { ...entry, format: ["camelCase", "PascalCase", "UPPER_CASE"] },
    ];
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
      // The plugin ships some of these as warnings, which fail nothing.
      rules: errors(Object.keys(reactHooks.configs.recommended.rules)),
    },
    {
      files: namingFiles,
      rules: { "@typescript-eslint/naming-convention": reactNamingConvention },
    },
  ];
}

// Code that also renders on a server (framework bindings) reads no browser global and never imports `react-dom`. Tests are
// not shipped: they read globals to assert on them and use `react-dom` for hydration.
export function ssrSafe({ files }) {
  const globalsOfTheBrowser = ["window", "self", "document", "navigator", "location"];
  return {
    files,
    ignores: testFiles,
    rules: {
      "no-restricted-globals": [
        "error",
        {
          checkGlobalObject: true,
          globals: globalsOfTheBrowser.map((name) => ({
            name,
            message:
              "Bindings render on the server too: use a ref'd element, not a global (doc 27 §8).",
          })),
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["react-dom", "react-dom/*"],
              message: "The bindings never import react-dom (it is not a peer dependency).",
            },
          ],
        },
      ],
    },
  };
}

export function createConfig({ tsconfigRootDir }) {
  return defineConfig(
    // Build output and generated code, in every package.
    globalIgnores([
      "**/dist/",
      "**/dist-wallet/",
      "**/storybook-static/",
      "**/.next/",
      "**/generated/",
      "**/coverage/",
      "**/.turbo/",
    ]),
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
        "openpurchase/core-entries": ["error", { entries: coreEntries }],
        ...ratchetRules,
      },
    },
    {
      // Shipped code handles card data: it logs nothing but a warning to the integrator.
      files: ["**/src/**"],
      rules: { "no-console": ["error", { allow: ["warn"] }] },
    },
    {
      ignores: sizeExemptFiles,
      rules: {
        "max-lines": ["error", { max: 500, skipBlankLines: true, skipComments: true }],
        "max-lines-per-function": [
          "error",
          { max: 150, skipBlankLines: true, skipComments: true, IIFEs: true },
        ],
      },
    },
    {
      files: testFiles,
      rules: {
        // A test whose subject is a package entry imports the package by name.
        "openpurchase/no-relative-index-import": ["error", { allowOwnName: true }],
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
      // Ambient declarations name platform globals we do not choose (`__OP_FLAG__`); every other name keeps its format. Nothing
      // here is type-checked, so every selector that needs types is dropped.
      files: ["**/*.d.ts"],
      extends: [tseslint.configs.disableTypeChecked],
      rules: {
        "@typescript-eslint/naming-convention": [
          "error",
          { selector: "variable", format: null },
          ...namingConvention.filter(
            (entry) =>
              typeof entry !== "string" &&
              entry.selector !== "variable" &&
              entry.types === undefined,
          ),
        ],
      },
    },
    {
      // Plain JavaScript has no type information, so the naming rule keeps its name formats and drops only the selector that
      // needs types. ESLint rule visitors are methods named after ESTree nodes (`CallExpression`), which we do not choose.
      files: ["**/*.js"],
      extends: [tseslint.configs.disableTypeChecked],
      languageOptions: { globals: globals.node },
      rules: {
        "@typescript-eslint/naming-convention": [
          ...namingConvention.filter(
            (entry) => typeof entry === "string" || entry.types === undefined,
          ),
          { selector: "objectLiteralMethod", format: null },
        ],
      },
    },
    {
      // Config files must export their config by default; the enum ban stays.
      files: ["**/*.config.{js,ts}"],
      rules: { "no-restricted-syntax": ["error", enumBan] },
    },
    prettier,
  );
}

export const platformNeutral = {
  rules: {
    "no-restricted-globals": [
      "error",
      {
        // `globalThis.fetch` is the same global as `fetch`.
        checkGlobalObject: true,
        globals: [
          "window",
          "self",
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
      },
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

// Which element may import which, for every file under `src/`; files import the defining module, never a barrel (the plugin's `no-relative-index-import` guards that).
export function boundaries({ rootPath, elements, rules, ...rest }) {
  if ("policies" in rest) {
    throw new Error("boundaries() takes no policies: change the areas instead (ADR-043).");
  }
  return {
    files: ["src/**/*.{js,jsx,ts,tsx}"],
    plugins: { boundaries: boundariesPlugin },
    settings: {
      "boundaries/root-path": rootPath,
      "boundaries/elements": Object.entries(elements).map(([type, pattern]) => ({
        type,
        pattern,
        partialMatch: false,
      })),
      "import/resolver": { [importResolver]: {} },
    },
    rules: {
      // A new folder is declared as an area before anything can live in it.
      "boundaries/no-unknown-files": "error",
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
