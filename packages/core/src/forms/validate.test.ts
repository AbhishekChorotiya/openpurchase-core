import { describe, expect, it } from "vitest";
import { markSensitive } from "../lib/brand.js";
import type { PlannedField, CompiledFormSchema } from "./form-contracts.js";
import { SealedValues } from "./sealed.js";
import { sensitiveRecord } from "./forms.fixtures.js";
import { isBlank, normalizeValue, validateForm, validateValue } from "./validate.js";

const SENTINEL = "SENTINEL-VALUE-123";

function field(patch: Partial<PlannedField> = {}): PlannedField {
  return {
    id: "f",
    kind: "text",
    required: true,
    label: { text: "F" },
    rules: [{ rule: "required" }, { rule: "max_length", value: 10 }],
    maxLength: 10,
    scope: "billing",
    ...patch,
  };
}
const check = (f: PlannedField, v: string | undefined) =>
  validateValue(f, v === undefined ? undefined : markSensitive(v));

describe("validateValue", () => {
  it("reports required before anything else", () => {
    expect(check(field({ kind: "email", rules: [{ rule: "email" }] }), "   ")).toEqual({
      field: "f",
      code: "field_required",
      rule: "required",
    });
    expect(check(field(), undefined)?.code).toBe("field_required");
  });

  it("passes a blank optional value", () => {
    expect(check(field({ required: false }), "")).toBeUndefined();
  });

  it("checks max_length before regex or email", () => {
    const emailField = field({ kind: "email", maxLength: 5, rules: [{ rule: "email" }] });
    expect(check(emailField, "not-an-email")).toEqual({
      field: "f",
      code: "field_invalid",
      rule: "max_length",
    });
  });

  it("measures the trimmed value", () => {
    expect(check(field({ maxLength: 3 }), "  abc  ")).toBeUndefined();
  });

  it("validates email shape", () => {
    const emailField = field({ kind: "email", maxLength: 100, rules: [{ rule: "email" }] });
    expect(check(emailField, "a@b.co")).toBeUndefined();
    expect(check(emailField, "a@b")).toMatchObject({ rule: "email" });
    expect(check(emailField, "a b@c.de")).toMatchObject({ rule: "email" });
    expect(
      check(
        field({ kind: "email", maxLength: 400, rules: [{ rule: "email" }] }),
        `${"a".repeat(250)}@b.co`,
      ),
    ).toMatchObject({
      rule: "email",
    });
  });

  it("validates phone as 6 to 15 digits, tolerating separators", () => {
    const phoneField = field({ kind: "phone", maxLength: 30, rules: [{ rule: "phone" }] });
    expect(check(phoneField, "+1 (415) 555-0100")).toBeUndefined();
    expect(check(phoneField, "12345")).toMatchObject({ rule: "phone" });
    expect(check(phoneField, "1234567890123456")).toMatchObject({ rule: "phone" });
    expect(check(phoneField, "12ab5678")).toMatchObject({ rule: "phone" });
  });

  it("validates names: not digits only", () => {
    const nameField = field({ kind: "name", maxLength: 50, rules: [{ rule: "name" }] });
    expect(check(nameField, "Ada")).toBeUndefined();
    expect(check(nameField, "12345")).toMatchObject({ rule: "name" });
  });

  it("applies a regex rule and skips a pattern that cannot compile or is oversized", () => {
    const regexField = (pattern: string) =>
      field({ maxLength: 20, rules: [{ rule: "regex", pattern }] });
    expect(check(regexField("^\\d{5}$"), "12345")).toBeUndefined();
    expect(check(regexField("^\\d{5}$"), "1234")).toMatchObject({ rule: "regex" });
    expect(check(regexField("("), "x")).toBeUndefined();
    expect(check(regexField("a".repeat(600)), "x")).toBeUndefined();
  });

  it("requires a member of the option list and uppercases countries", () => {
    const countryField = field({
      kind: "country",
      maxLength: 2,
      options: [{ value: "US" }, { value: "DE" }],
    });
    expect(check(countryField, " us ")).toBeUndefined();
    expect(check(countryField, "UK")).toEqual({
      field: "f",
      code: "field_invalid",
      rule: "options",
    });
  });
});

describe("validateForm", () => {
  const schema: CompiledFormSchema = {
    version: 1,
    paymentMethodType: "card",
    requiresCardFields: true,
    fields: [
      field({ id: "a" }),
      field({ id: "b", kind: "email", maxLength: 100, rules: [{ rule: "email" }] }),
    ],
  };

  it("returns errors in schema order with ids and rules only", () => {
    const errors = validateForm(schema, sensitiveRecord({ b: SENTINEL }));
    expect(errors).toEqual([
      { field: "a", code: "field_required", rule: "required" },
      { field: "b", code: "field_invalid", rule: "email" },
    ]);
    expect(JSON.stringify(errors)).not.toContain(SENTINEL);
  });

  it("lets a default satisfy required only: no other rule runs on it, so no error reveals it", () => {
    const defaults = new SealedValues([
      ["a", SENTINEL],
      ["b", SENTINEL],
    ]);
    expect(validateForm(schema, sensitiveRecord({}), defaults)).toEqual([]);
    // A typed value is checked against every rule, and a blank one falls back to the default.
    expect(validateForm(schema, sensitiveRecord({ a: "  ", b: "bad" }), defaults)).toEqual([
      { field: "b", code: "field_invalid", rule: "email" },
    ]);
    const only = {
      ...schema,
      fields: [field({ id: "a", rules: [{ rule: "regex", pattern: "^\\d+$" }] })],
    };
    expect(validateForm(only, sensitiveRecord({ a: "x" }), defaults)).toHaveLength(1);
    expect(validateForm(only, sensitiveRecord({}), defaults)).toEqual([]);
  });

  it("does not let a default stand in for a field the customer cleared", () => {
    const defaults = new SealedValues([["a", SENTINEL]]);
    expect(
      validateForm(schema, sensitiveRecord({ b: "a@b.co" }), defaults, new Set(["a"])),
    ).toEqual([{ field: "a", code: "field_required", rule: "required" }]);
  });

  it("ignores inherited keys and passes valid values", () => {
    expect(validateForm(schema, sensitiveRecord({ a: "x", b: "a@b.co" }))).toEqual([]);
    expect(
      validateForm({ ...schema, fields: [field({ id: "toString" })] }, sensitiveRecord({})),
    ).toHaveLength(1);
  });
});

describe("a public-shaped field", () => {
  // The form frame validates the schema it was sent: labels are plain strings and there is no scope.
  const publicField = {
    id: "p",
    kind: "email",
    required: true,
    label: "Email",
    maxLength: 20,
    rules: [{ rule: "required" }, { rule: "email" }],
    options: [{ value: "a@b.co", label: "A" }],
  } as const;
  const internal = field({
    id: "p",
    kind: "email",
    maxLength: 20,
    rules: [{ rule: "required" }, { rule: "email" }],
    options: [{ value: "a@b.co" }],
  });

  it.each(["", "nope", "a@b.co", "c@d.co"])("gives the same result as the engine's for %j", (v) => {
    expect(validateValue(publicField, markSensitive(v))).toEqual(
      validateValue(internal, markSensitive(v)),
    );
    expect(validateForm({ fields: [publicField] }, sensitiveRecord({ p: v }))).toEqual(
      validateForm({ fields: [internal] }, sensitiveRecord({ p: v })),
    );
  });

  it("never puts the value in an error", () => {
    const errors = validateForm({ fields: [publicField] }, sensitiveRecord({ p: SENTINEL }));
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).not.toContain(SENTINEL);
  });
});

describe("normalizeValue / isBlank", () => {
  it("trims and uppercases only countries", () => {
    expect(normalizeValue("country", markSensitive(" de "))).toBe("DE");
    expect(normalizeValue("text", markSensitive(" de "))).toBe("de");
  });

  it("detects blanks", () => {
    expect(isBlank(undefined)).toBe(true);
    expect(isBlank(markSensitive("  "))).toBe(true);
    expect(isBlank(markSensitive("x"))).toBe(false);
  });
});
