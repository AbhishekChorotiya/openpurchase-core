// Checks the headless-form label catalogs: ar has exactly the keys of en, and every string is plain text.
// Typed parity for consumers: `const ar: Record<keyof typeof en, string> = arJson` fails typecheck on a missing key.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const en = readJson("../locales/en.forms.json");
const ar = readJson("../locales/ar.forms.json");

test("ar forms catalog has exactly the keys of en", () => {
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
});

test("form strings are non-empty plain text without ICU arguments", () => {
  for (const catalog of [en, ar]) {
    for (const [key, text] of Object.entries(catalog)) {
      assert.equal(typeof text, "string", key);
      assert.ok(text.length > 0 && !/[{}<>]/.test(text), key);
    }
  }
});

test("catalogs cover the public billing and shipping field ids and the generic errors", () => {
  const ids = [
    "first_name",
    "last_name",
    "line1",
    "line2",
    "line3",
    "city",
    "state",
    "zip",
    "country",
  ];
  for (const group of ["billing", "shipping"]) {
    for (const id of ids) assert.ok(en[`${group}.address.${id}`], `${group}.address.${id}`);
    for (const id of ["country_code", "number"])
      assert.ok(en[`${group}.phone.${id}`], `${group}.phone.${id}`);
  }
  for (const key of [
    "email",
    "shipping.email",
    "form.error.field_required",
    "form.error.field_invalid",
  ]) {
    assert.ok(en[key], key);
  }
});

test("the second address line's placeholder never says it is optional", () => {
  for (const group of ["billing", "shipping"]) {
    assert.ok(en[`${group}.address.line2.placeholder`], group);
    assert.ok(!/optional/i.test(en[`${group}.address.line2.placeholder`]), group);
  }
});
