// `Linter`, not `RuleTester`: the preset's `noInlineConfig` adds its own warning to each directive, which `RuleTester` counts.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Linter } from "eslint";

import { noEslintDirectives } from "./no-eslint-directives.js";

const config = {
  plugins: { openpurchase: { rules: { "no-eslint-directives": noEslintDirectives } } },
  rules: { "openpurchase/no-eslint-directives": "error" },
  linterOptions: { noInlineConfig: true },
};

const reports = (code) =>
  new Linter()
    .verify(code, config)
    .filter((message) => message.ruleId !== null)
    .map((message) => message.messageId);

test("allows comments that only mention ESLint, and directive text in a string", () => {
  for (const code of [
    "// ESLint checks this file.\nwork();",
    "// eslint is strict here\nwork();",
    "/* The eslint-disable comment is banned. */\nwork();",
    "// global state lives in the store\nwork();",
    "// Prettier keeps this table; a prettier-ignore would hide it.\nwork();",
    "// v8 ignores unknown flags\nwork();",
    'const text = "/* eslint-disable */";',
  ]) {
    assert.deepEqual(reports(code), [], code);
  }
});

test("reports every directive form", () => {
  for (const code of [
    "work(); // eslint-disable-line",
    "// eslint-disable-next-line no-debugger\nwork();",
    "/* eslint-disable-next-line */\nwork();",
    "/* eslint-disable */\nwork();",
    "/* eslint-enable */\nwork();",
    "/* eslint no-debugger: off */\nwork();",
    "/* global OP */\nwork();",
    "/* globals OP */\nwork();",
    "/* exported work */\nwork();",
    "// prettier-ignore\nwork();",
    "/* prettier-ignore-start */\nwork();",
    "/* c8 ignore next */\nwork();",
    "// v8 ignore next\nwork();",
    "/* v8 ignore start */\nwork();",
    "/* istanbul ignore else */\nwork();",
    "work(); // gitleaks:allow",
    "/* a fake key, gitleaks:allow */\nwork();",
  ]) {
    assert.deepEqual(reports(code), ["directive"], code);
  }
});
