// A bad snippet for every restriction of the presets and of core's package configs, so one that stops firing (a pattern that
// matches nothing, a later block that replaces the rule) fails `pnpm check`. It runs outside turbo because it reads every package.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";

import { boundaries, ratchetRules } from "@repo/eslint-config";
import { createLinter, restrictionIds } from "@repo/eslint-config/linter.fixtures";
import ts from "typescript";

import { RATCHET, TYPED_RATCHET } from "./eslint.ratchet.fixtures.js";

const at = (directory) => createLinter(join(import.meta.dirname, directory));
const load = async (directory) => (await import(`./${directory}/eslint.config.js`)).default;

// Every lint root and one of its files.
const ROOTS = {
  ".": "eslint.config.js",
  "packages/assets": "scripts/build-tokens.js",
  "packages/core": "src/lib/base64.ts",
  "packages/wire": "src/spec.ts",
};

const PLATFORM_GLOBALS = [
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
];

const PLATFORM = {
  ...Object.fromEntries(
    PLATFORM_GLOBALS.map((name) => [`no-restricted-globals ${name}`, [`${name};`]]),
  ),
  "no-restricted-properties Date.now": ["Date.now();"],
  "no-restricted-properties Math.random": ["Math.random();"],
  "no-restricted-syntax TSEnumDeclaration": ["export enum Color { Red }"],
  "no-restricted-syntax ExportDefaultDeclaration": ["export default 1;"],
  "no-restricted-syntax NewExpression[callee.name='Date'][arguments.length=0]": ["new Date();"],
};

// Our own rules that the preset turns on; each rule's cases are in its own test.
const OWN = {
  "openpurchase/no-wildcard-target-origin": ['frame.postMessage(message, "*");'],
  "openpurchase/no-html-sinks": ['eval("1");', 'node.innerHTML = "";'],
  "openpurchase/message-listener-requires-helper": ['window.addEventListener("message", () => 1);'],
  "openpurchase/no-relative-index-import": ['import "./index.js";'],
  "openpurchase/no-eslint-directives": [
    "// eslint-disable-next-line\nexport const a = 1;",
    "// prettier-ignore\nexport const a = 1;",
    "/* v8 ignore next */\nexport const a = 1;",
  ],
  "openpurchase/no-fixture-import": ['import "./matchers.fixtures.js";'],
  "openpurchase/no-double-assertion": ["export const a = 1 as unknown as string;"],
  "openpurchase/no-type-assertion": ["export const a = 1 as number;"],
  "openpurchase/no-brand-outside-module": ["declare const brand: unique symbol;"],
  "openpurchase/no-bare-todo": ["// TODO: later\nexport const a = 1;"],
  "openpurchase/function-naming": [
    "export function onClick() {}",
    "export const getUser = async () => 1;",
    "export function loadAsync() {}",
  ],
  "openpurchase/type-naming": [
    "export interface IUser { id: string }",
    "export type TUser = string;",
  ],
  "openpurchase/short-names": ["export const a = 1;"],
  "openpurchase/no-negated-names": ["export const isNotReady = 1;"],
  "openpurchase/no-skipped-tests": [
    'it.skip("pays", () => 1);',
    'test.only("pays", () => 1);',
    'test.describe.fixme("group", () => 1);',
    'it("pays", { todo: true });',
  ],
  "openpurchase/core-entries": [
    'import "@openpurchase/core/api/wire/payments";',
    'export * from "@openpurchase/core/next";',
    'import "../../../core/packages/core/src/lib/base64.js";',
  ],
};
// Its rule reads only `workarounds/` folders, so it is linted as a `.js` file of one.
const WORKAROUND = {
  "openpurchase/workaround-requires-docs": ["export function withFix() {}"],
};

// The anti-corruption layer: wire types stay in the code that reads or writes the backend's format.
const WIRE = {
  "openpurchase/no-wire-type-leak": [
    'import "@openpurchase/core/api/wire/payments";',
    'import { PaymentWire } from "./payment.js";',
    'export { PaymentWire as Payment } from "../payment.js";',
    "export interface PaymentWire { id: string }",
    'export * from "./readers/payment.js";',
    'export * as payments from "./readers/payment.js";',
    'import * as readers from "./readers/payment.js";',
  ],
};

const COMMENTS = ["// @ts-ignore", "// @ts-nocheck", "// @ts-check"];
const TYPED = {
  "@typescript-eslint/ban-ts-comment": ["// @ts-expect-error: why", ...COMMENTS].map(
    (comment) => `${comment}\nexport const a = 1;`,
  ),
  "@typescript-eslint/naming-convention": [
    "export const snake_case = 1;",
    "export const _leading = 1;",
    "export const trailing_ = 1;",
    "export const PascalValue = 1;",
    "export type lower = string;",
    "export const flag: boolean = true;",
    "export const run = (flag: boolean) => flag;",
    "export class Box { constructor(readonly flag: boolean) {} }",
    "export const MAX_SRC_LENGTH = 1;",
  ],
  "@typescript-eslint/consistent-type-imports": [
    'import { Result } from "./result.js";\nexport type Outcome = Result<number, string>;',
  ],
  "@typescript-eslint/consistent-type-exports": ['export { Result } from "./result.js";'],
  "@typescript-eslint/restrict-template-expressions": [`export const text = \`\${{}}\`;`],
  "@typescript-eslint/prefer-promise-reject-errors": ['void Promise.reject("no");'],
  // A directive comment switches nothing off.
  "no-debugger": ["// eslint-disable-next-line no-debugger\ndebugger;"],
};

// The folder of a globbed file, with `/` on Windows too.
const folderOf = (file) => dirname(file).replaceAll(sep, "/");

test("every lint root is listed and applies the preset", async () => {
  const roots = globSync("packages/*/eslint.config.js", { cwd: import.meta.dirname });
  assert.deepEqual([".", ...roots.map(folderOf)].sort(), Object.keys(ROOTS).sort());
  for (const [directory, file] of Object.entries(ROOTS)) {
    await at(directory).fires(file, "openpurchase/no-html-sinks", 'eval("1");');
  }
});

test("every declared restriction has a snippet here", async () => {
  const configs = await Promise.all(Object.keys(ROOTS).map(load));
  const tested = new Set(Object.keys({ ...PLATFORM, ...OWN, ...WORKAROUND, ...WIRE }));
  const untested = restrictionIds(configs).filter((id) => !tested.has(id));
  assert.deepEqual(untested, []);
});

test("platform-neutral code cannot reach the platform", async () => {
  await at("packages/core").restricts("src/lib/base64.ts", PLATFORM);
  await at("packages/wire").restricts("src/spec.ts", PLATFORM);
  // Through a global object, the same platform.
  for (const code of ["globalThis.fetch;", 'globalThis["crypto"];', "globalThis.console.log();"]) {
    await at("packages/core").fires("src/lib/base64.ts", "no-restricted-globals", code);
  }
});

test("the preset's own rules fire", async () => {
  const core = at("packages/core");
  await core.restricts("src/lib/base64.ts", { ...OWN, ...TYPED });
  await core.restricts("src/workarounds/with-fix.js", WORKAROUND);
  await core.restricts("src/BadName.js", { "unicorn/filename-case": ["export const a = 1;"] });
  await core.restricts("src/lib/plain.js", {
    "@typescript-eslint/naming-convention": ["export const snake_case = 1;"],
  });
  await core.restricts("src/ambient.d.ts", {
    "@typescript-eslint/naming-convention": ["export interface lower {}"],
  });
});

test("names: files are checked too, and a boolean needs its prefix only where it is named", async () => {
  const core = at("packages/core");
  await core.fires("src/lib/ctx.js", "unicorn/name-replacements", "export const value = 1;");
  await core.silent(
    "src/lib/base64.ts",
    "@typescript-eslint/naming-convention",
    "export const run = ({ flag }: { flag: boolean }) => flag;",
  );
  // A declaration file has no type information: a selector that needs types would crash the lint of it.
  await core.silent(
    "src/ambient.d.ts",
    "@typescript-eslint/naming-convention",
    "export declare function run(flag: boolean): void;",
  );
});

test("every rule the preset adds to the recommended sets fires", async () => {
  const listed = Object.keys({ ...RATCHET, ...TYPED_RATCHET });
  assert.deepEqual(listed.sort(), Object.keys(ratchetRules).sort());
  const core = at("packages/core");
  for (const [rule, code] of Object.entries(RATCHET)) {
    await core.fires("src/lib/plain.js", rule, code);
  }
  for (const [rule, code] of Object.entries(TYPED_RATCHET)) {
    await core.fires("src/lib/base64.ts", rule, code);
  }
});

test("test files keep every ban but the two they need", async () => {
  const core = at("packages/core");
  const file = "src/lib/narrow.test.ts";
  await core.restricts(file, {
    "@typescript-eslint/ban-ts-comment": ["// @ts-expect-error", ...COMMENTS].map(
      (comment) => `${comment}\nexport const a = 1;`,
    ),
    "openpurchase/no-html-sinks": ['eval("1");', 'node.insertAdjacentHTML("beforeend", "");'],
  });
  await core.silent(
    file,
    "@typescript-eslint/ban-ts-comment",
    "// @ts-expect-error: a negative type test\nexport const a = 1;",
  );
  await core.silent(file, "openpurchase/no-html-sinks", 'node.innerHTML = "";');
});

test("the preset's category rules apply to their files only", async () => {
  const core = at("packages/core");
  const long = "void 0;\n".repeat(501);
  await core.fires("src/lib/base64.ts", "max-lines", long);
  await core.silent("src/lib/narrow.test.ts", "max-lines", long);
  const longFunction = `export function run() {\n${"void 0;\n".repeat(149)}}`;
  await core.fires("src/lib/base64.ts", "max-lines-per-function", longFunction);
  await core.silent("src/lib/narrow.test.ts", "max-lines-per-function", longFunction);
  await core.fires("src/lib/base64.ts", "no-console", "console.log();");
  await core.silent("src/lib/base64.ts", "no-console", "console.warn();");
  await at("packages/assets").silent("scripts/build-tokens.js", "no-console", "console.log();");
  await core.fires("src/lib/plain.js", "no-restricted-syntax", "export default 1;");
  await at(".").silent("eslint.config.js", "no-restricted-syntax", "export default 1;");
});

test("only the readers, request builders and registries use wire types", async () => {
  const core = at("packages/core");
  await core.restricts("src/session/state/start-gate.ts", WIRE);
  await core.restricts("src/api/call.ts", WIRE);
  await core.fires(
    "src/api/call.ts",
    "openpurchase/no-wire-type-leak",
    'import "./wire/payments.js";',
  );
  await core.silent(
    "src/api/readers/payment.ts",
    "openpurchase/no-wire-type-leak",
    'import "../wire/payments.js";',
  );
  await core.fires(
    "src/api/readers/payment.ts",
    "openpurchase/no-wire-type-leak",
    'export type { PaymentsResponseWire } from "../wire/payments.js";',
  );
});

test("a package imports itself by name only from a test", async () => {
  const core = at("packages/core");
  const rule = "openpurchase/no-relative-index-import";
  const code = 'import "@openpurchase/core/public";';
  await core.fires("src/lib/base64.ts", rule, code);
  await core.fires(
    "src/lib/base64.ts",
    rule,
    'export const load = () => import("@openpurchase/core/public");',
  );
  await core.silent("src/public/public-types.test-d.ts", rule, code);
});

test("the spec check imports only the wire types and the endpoints", async () => {
  const wire = at("packages/wire");
  const rule = "openpurchase/core-entries";
  await wire.fires("src/spec.ts", rule, 'import "@openpurchase/core/session";');
  for (const entry of ["api", "api/wire/payments"]) {
    await wire.silent("src/spec.ts", rule, `import "@openpurchase/core/${entry}";`);
  }
});

// Each layer: one of its modules, and the other layers it may import.
const LAYERS = {
  errors: ["src/errors/codes.ts", []],
  lib: ["src/lib/base64.ts", ["errors"]],
  ports: ["src/ports/clock.ts", ["lib", "errors", "domain"]],
  runtime: ["src/runtime/async.ts", ["ports"]],
  domain: ["src/domain/card/brands.ts", ["errors", "lib"]],
  public: ["src/public/appearance.ts", ["errors", "domain"]],
  forms: ["src/forms/plan.ts", ["lib", "errors", "domain"]],
  "field-config": [
    "src/field-config/superposition/cac/compile.ts",
    ["lib", "errors", "domain", "forms"],
  ],
  api: ["src/api/call.ts", ["errors", "lib", "ports", "runtime", "domain", "public", "forms"]],
  telemetry: ["src/telemetry/batcher.ts", ["lib", "ports", "errors"]],
  session: [
    "src/session/state/start-gate.ts",
    [
      "errors",
      "lib",
      "ports",
      "runtime",
      "domain",
      "public",
      "api",
      "forms",
      "field-config",
      "telemetry",
    ],
  ],
};

test("a core layer imports only the layers below it", async () => {
  const declared = (await load("packages/core"))
    .flatMap((block) => block.settings?.["boundaries/elements"] ?? [])
    .map((element) => element.type);
  assert.deepEqual(declared.sort(), Object.keys(LAYERS).sort());
  const targets = {
    ...Object.fromEntries(Object.entries(LAYERS).map(([layer, [file]]) => [layer, file])),
    "(no layer)": "scripts/trim-sdk-config-fixture.js",
  };
  const core = at("packages/core");
  for (const [layer, [file, allowed]] of Object.entries(LAYERS)) {
    const forbidden = Object.keys(targets).filter(
      (name) => name !== layer && !allowed.includes(name),
    );
    assert.deepEqual(await core.blockedImports(file, targets), forbidden, `imports of ${layer}`);
  }
});

test("a folder under src/ that is no layer holds no file", async () => {
  await at("packages/core").fires(
    "src/new-layer/module.js",
    "boundaries/no-unknown-files",
    "export const a = 1;",
  );
});

// Vitest has no lint rule for it: the shared test options make a test that runs no assertion fail.
test("a core test must assert", async () => {
  const manifests = globSync("{packages,tooling}/*/package.json", { cwd: import.meta.dirname });
  const tested = manifests.filter((manifest) => {
    const { scripts } = JSON.parse(readFileSync(join(import.meta.dirname, manifest), "utf8"));
    return scripts?.test?.startsWith("vitest");
  });
  assert.deepEqual(tested.map(folderOf), ["packages/core"]);
  const { default: config } = await import("./packages/core/vitest.config.js");
  assert.equal(config.test.expect.requireAssertions, true);
});

// The compiler has no lint rule for it either: every tsconfig preset takes it from the base.
test("TypeScript allows only erasable syntax", () => {
  const base = join(import.meta.dirname, "tooling/tsconfig/base.json");
  const { config } = ts.readConfigFile(base, ts.sys.readFile);
  assert.equal(config.compilerOptions.erasableSyntaxOnly, true);
});

test("boundaries takes no policies", () => {
  assert.throws(() => boundaries({ rootPath: ".", elements: {}, rules: {}, policies: [] }));
});
