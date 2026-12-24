// Checks the built token allowlist, the locale catalogs (completeness, ICU shape) and the generated error maps.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const readJson = (path) => JSON.parse(read(path));

const tokens = readJson("../dist/tokens.json");
const en = readJson("../locales/en.json");
const ar = readJson("../locales/ar.json");

// Names of the `{arg}` placeholders; a minimal ICU reader that also rejects unbalanced braces.
function icuArguments(message) {
  const names = new Set();
  let depth = 0;
  let start = -1;
  for (let index = 0; index < message.length; index += 1) {
    const char = message[index];
    if (char === "{") {
      if (depth === 0) start = index + 1;
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      assert.ok(depth >= 0, `unbalanced "}" in: ${message}`);
      if (depth === 0) names.add(message.slice(start, index).split(",")[0].trim());
    }
  }
  assert.equal(depth, 0, `unbalanced "{" in: ${message}`);
  return names;
}

test("tokens.json lists every public token and no primitive", () => {
  const css = read("../dist/tokens.css");
  const paths = Object.keys(tokens);
  assert.ok(paths.length > 40);
  for (const path of paths) {
    assert.ok(!path.startsWith("ref."), path);
    assert.match(tokens[path].cssVar, /^--op-[a-z0-9-]+$/);
    assert.ok(css.includes(`${tokens[path].cssVar}:`), `${path} missing from tokens.css`);
    assert.ok(tokens[path].type && tokens[path].default.length > 0, path);
  }
  const cssVariables = [...css.matchAll(/^\s*(--op-[a-z0-9-]+):/gm)].map((match) => match[1]);
  assert.deepEqual(new Set(cssVariables), new Set(paths.map((path) => tokens[path].cssVar)));
});

test("tokens.json has the focus, shadow and easing tokens the docs reference", () => {
  for (const path of [
    "color.focus.ring",
    "border.width.focus",
    "size.control.height",
    "font.size.base",
    "shadow.control",
    "shadow.container",
    "shadow.focus",
    "motion.easing.standard",
  ]) {
    assert.ok(tokens[path], path);
  }
});

test("ar has exactly the keys of en, with the same arguments", () => {
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) {
    assert.deepEqual([...icuArguments(ar[key])].sort(), [...icuArguments(en[key])].sort(), key);
    assert.ok(ar[key].length > 0, key);
  }
});

test("every string is flat text under a dotted key", () => {
  for (const [key, text] of Object.entries(en)) {
    assert.match(key, /^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+$/, key);
    assert.equal(typeof text, "string", key);
  }
});

// Core checks that the catalogs' `error.*` keys are exactly its error codes (errors/codes.test.ts).
test("per-locale error maps hold the catalog's error strings, with no arguments", () => {
  for (const [locale, catalog] of [
    ["en", en],
    ["ar", ar],
  ]) {
    const errors = readJson(`../dist/locales/${locale}.errors.json`);
    const expected = Object.entries(catalog)
      .filter(([key]) => key.startsWith("error."))
      .map(([key, text]) => [key.slice("error.".length), text]);
    assert.ok(expected.length > 0, locale);
    assert.deepEqual(errors, Object.fromEntries(expected), locale);
    for (const [code, text] of Object.entries(errors)) {
      assert.equal(icuArguments(text).size, 0, `${locale}.${code} has arguments`);
    }
  }
});

test("package exports point at files that exist", () => {
  const { exports } = readJson("../package.json");
  for (const target of Object.values(exports)) read(`../${target}`);
});
