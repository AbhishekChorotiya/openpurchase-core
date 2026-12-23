import { ruleTester } from "../rule-tester.fixtures.js";
import { workaroundRequiresDocs } from "./workaround-requires-docs.js";

const filename = "src/workarounds/with-fix.ts";
const docs = "/** Fixes it.\n * @remarks Remove when fixed. */\n";
const missing = (name) => [{ messageId: "missingRemarks", data: { name } }];

ruleTester.run("workaround-requires-docs", workaroundRequiresDocs, {
  valid: [
    { code: "export function withFix() {}", filename: "src/shared/with-fix.ts" },
    { code: `${docs}export function withFix() {}`, filename },
    { code: `${docs}export const withFix = () => {};`, filename },
    { code: `${docs}function withFix() {}\nexport { withFix };`, filename },
    { code: `${docs}export { withFix };`, filename },
    { code: "export function withdraw() {} export const helper = 1;", filename },
    { code: "function withFix() {}", filename },
    { code: 'export { withFix } from "./other.js";', filename },
  ],
  invalid: [
    { code: "export function withFix() {}", filename, errors: missing("withFix") },
    { code: "export const withFix = () => {};", filename, errors: missing("withFix") },
    {
      code: "/** Fixes it. */\nexport function withFix() {}",
      filename,
      errors: missing("withFix"),
    },
    { code: "// @remarks\nexport function withFix() {}", filename, errors: missing("withFix") },
    { code: "function withFix() {}\nexport { withFix };", filename, errors: missing("withFix") },
    { code: "const fix = 1;\nexport { fix as with2 };", filename, errors: missing("with2") },
  ],
});
