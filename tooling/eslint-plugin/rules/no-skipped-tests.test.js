import { ruleTester } from "../rule-tester.fixtures.js";
import { noSkippedTests } from "./no-skipped-tests.js";

const banned = (...names) => names.map((name) => ({ messageId: "modifier", data: { name } }));
const only = (code, ...names) => ({ code, errors: banned(...names) });

ruleTester.run("no-skipped-tests", noSkippedTests, {
  valid: [
    'it("pays", () => 1);',
    'describe.each(rows)("%s", ({ name }) => name);',
    'it.concurrent("pays", async ({ expect }) => expect(1).toBe(1));',
    'test.describe("group", () => { test("pays", { tag: "@webkit" }, async ({ page }) => page); });',
    'test.describe.configure({ mode: "serial" });',
    "const test = base.extend({ only: 1 });",
    // Not a test function.
    "schema.skip(1); list.only; iterator.next().todo;",
    'run("pays", { only: true }, ({ skip }) => skip);',
    'it("pays", (context) => context.expect);',
    // Other names that are no test function.
    'import { z } from "zod"; z.skip(1); const check = z; check.only(1);',
    'import * as schema from "zod"; schema.only;',
    "const run = builder.extend({}); run.skip(1); const { only } = run;",
    "const loop = loop.next; loop.skip(1);",
    'import { test as base, expect } from "@playwright/test"; export const test = base.extend({ page: 1 });',
    'import { mock } from "node:test"; mock.fn();',
  ],
  invalid: [
    only('it.skip("pays", () => 1);', "skip"),
    only('it["skip"]("pays", () => 1);', "skip"),
    only('test.only("pays", () => 1);', "only"),
    only('describe.todo("pays");', "todo"),
    only('suite.skipIf(isCi)("pays", () => 1);', "skipIf"),
    only('it.runIf(isCi)("pays", () => 1);', "runIf"),
    only('it.fails("pays", () => 1);', "fails"),
    only('it.concurrent.skip.each(rows)("%s", () => 1);', "skip"),
    only("const hidden = it.skip;", "skip"),
    // Playwright.
    only('test.fixme("pays", async () => 1);', "fixme"),
    only('test.fail("pays", async () => 1);', "fail"),
    only('test.describe.only("group", () => 1);', "only"),
    only('test.describe.serial.skip("group", () => 1);', "skip"),
    only('test("pays", async () => test.skip(isFirefox, "no ApplePaySession"));', "skip"),
    only('test("pays", async () => test.info().fixme());', "fixme"),
    only('test("pays", async ({ page }, testInfo) => testInfo.skip());', "skip"),
    // Options and the test context.
    only('it("pays", { skip: true }, () => 1);', "skip"),
    only('describe("group", { only: true }, () => 1);', "only"),
    only('it.each(rows)("%s", { todo: true }, () => 1);', "todo"),
    only('it("pays", () => 1, { "fails": true });', "fails"),
    only('it("pays", ({ skip }) => skip());', "skip"),
    only('it("pays", function (context) { context.skip(); });', "skip"),
    only('test("pays", async (t) => { t.todo(); });', "todo"),
    // Another name for a test function, or for one of its modifiers.
    only('import { it as check } from "vitest"; check.skip("pays", () => 1);', "skip"),
    only('import { test as base } from "@playwright/test"; base.only("pays", () => 1);', "only"),
    only('import { it as check } from "vitest"; check("pays", { only: true }, () => 1);', "only"),
    only('import * as vitest from "vitest"; vitest.it.skip("pays", () => 1);', "skip"),
    only('import runner from "node:test"; runner.skip("pays");', "skip"),
    only('import { skip, only as focus } from "node:test";', "skip", "only"),
    only('const check = it; check.only("pays", () => 1);', "only"),
    only('const mine = test.extend({}); mine.skip("pays", () => 1);', "skip"),
    only("const current = test.info(); current.fixme();", "fixme"),
    only("const { skip, only: focus } = it;", "skip", "only"),
    // The context in any parameter.
    only('test("pays", async ({ page }, info) => info.skip());', "skip"),
    only('test("pays", async ({ page }, info) => info.fixme());', "fixme"),
    only('it.for(rows)("%s", (row, { skip }) => skip());', "skip"),
    only("test.beforeEach(async ({ page }, info) => info.skip());", "skip"),
  ],
});
