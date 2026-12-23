import { ruleTester } from "../rule-tester.fixtures.js";
import { noBrandOutsideModule } from "./no-brand-outside-module.js";

const brand = "declare const brand: unique symbol;";
const mint = `
export function mint(value: string): Branded;
export function mint(value: string): unknown {
  return value;
}`;

ruleTester.run("no-brand-outside-module", noBrandOutsideModule, {
  valid: [
    { code: brand, filename: "src/lib/brand.ts" },
    { code: mint, filename: "src/lib/brand.ts" },
    "function read(value: string): unknown { return value; }",
    "function pick(value: string): string; function pick(value: string): string { return value; }",
    "function a(x: string): void; function read(value: string): unknown { return value; }",
    'const key = Symbol("key"); type Keys = keyof Shape;',
  ],
  invalid: [
    { code: brand, filename: "src/lib/other.ts", errors: [{ messageId: "outside" }] },
    { code: brand, filename: "src/brand.ts", errors: [{ messageId: "outside" }] },
    { code: mint, filename: "src/session/mint.ts", errors: [{ messageId: "overload" }] },
    {
      code: "function mint(value: string): Branded; function mint(value: string): unknown { return value; }",
      errors: [{ messageId: "overload" }],
    },
  ],
});
