import { ruleTester } from "../rule-tester.fixtures.js";
import { shortNames } from "./short-names.js";

const short = [{ messageId: "short" }];
const twice = [...short, ...short];
// `head` opens a block; the result spans `size` lines from `head` to the closing brace.
const spanning = (head, size) => `${head} {\n${"  work();\n".repeat(size - 2)}}`;

ruleTester.run("short-names", shortNames, {
  valid: [
    // An import keeps its module's name.
    { code: 'import { z } from "zod";\nexport const schema = z.string();' },
    { code: 'import z, * as v from "zod";' },
    // A comparator in a short lambda.
    { code: "export const sorted = list.sort((a, b) => a - b);" },
    { code: spanning("function load(a)", 10) },
    { code: spanning("for (let i = 0; i < 1; i += 1)", 10) },
    // Only the declaring scope counts, however long the scope around it.
    { code: spanning("function load() {\n  list.map((x) => x);\n  if (ready)", 20) + "\n}" },
    // Type parameters are free.
    { code: "export type Box<T> = T[];" },
    { code: "export type Keys<T> = { [K in keyof T]: T[K] extends (infer U)[] ? U : never };" },
    { code: spanning("export function wrap<T>(value: T)", 20) },
    // Property names are not declarations.
    { code: "export const point = { x: 1, y: 2 };" },
  ],
  invalid: [
    { code: "const a = 1;", errors: short },
    { code: "export function f() {}", errors: short },
    { code: "class C {}", errors: short },
    { code: "type A = string;", errors: short },
    { code: "const { t } = useText();", errors: short },
    { code: spanning("function load(a)", 11), errors: short },
    { code: spanning("const load = (a, b) =>", 11), errors: twice },
    { code: spanning("function load() {\n  const n = 1;\n  if (n)", 11) + "\n}", errors: short },
    { code: spanning("for (let i = 0; i < 1; i += 1)", 11), errors: short },
    { code: `try {\n  work();\n} ${spanning("catch (e)", 11)}`, errors: short },
  ],
});
