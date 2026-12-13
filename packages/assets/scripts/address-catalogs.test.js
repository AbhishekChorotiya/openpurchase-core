// Checks the frame-only address catalog, the dial codes and the subdivision datasets that the form frame loads lazily.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
// Pure data module of the engine: the one list of regions the backend accepts (Node strips the types).
import { COUNTRY_ALPHA2 } from "../../core/src/field-config/superposition/decode/country-alpha2.ts";

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const en = readJson("../locales/en.address.json");
const ar = readJson("../locales/ar.address.json");

test("ar address catalog has exactly the keys of en", () => {
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
});

test("address strings are non-empty plain text without ICU arguments", () => {
  for (const catalog of [en, ar]) {
    for (const [key, text] of Object.entries(catalog)) {
      assert.ok(text.length > 0 && !/[{}<>]/.test(text), key);
    }
  }
});

test("dial codes have exactly one entry per region the form engine offers", () => {
  assert.deepEqual(Object.keys(readJson("../dial-codes.json")).sort(), [...COUNTRY_ALPHA2].sort());
});

test("dial codes are keyed by upper-case alpha-2 and look like +digits", () => {
  const codes = readJson("../dial-codes.json");
  for (const [region, code] of Object.entries(codes)) {
    assert.match(region, /^[A-Z]{2}$/);
    assert.match(code, /^\+[1-9]\d{0,3}$/, region);
  }
});

test("subdivision datasets have the expected sizes, plain codes and non-empty English names", () => {
  const sizes = { us: 56, ca: 13, au: 8 };
  for (const [country, size] of Object.entries(sizes)) {
    const entries = Object.entries(readJson(`../subdivisions/${country}.json`));
    assert.equal(entries.length, size, country);
    for (const [code, name] of entries) {
      assert.match(code, /^[A-Z]{2,3}$/, `${country} ${code}`);
      assert.ok(name.trim().length > 0, `${country} ${code}`);
    }
  }
});
