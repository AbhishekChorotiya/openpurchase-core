import { describe, expect, it } from "vitest";
import { anyNumber } from "../../../lib/matchers.fixtures.js";
import { decodeFields, type FlatFieldsView } from "./decode.js";
import { COUNTRY_ALPHA2 } from "./country-alpha2.js";

type Attributes = Record<string, unknown>;

function flatOf(bases: Record<string, Attributes>): FlatFieldsView {
  return {
    bases: () => Object.keys(bases),
    get: (base, attribute) => bases[base]?.[attribute],
  };
}

function field(overrides: Attributes): Attributes {
  return {
    is_required: true,
    confirm_request_write_path: "payment_method_data.billing.address.line1",
    field_render_type: "Generic",
    ...overrides,
  };
}

describe("decodeFields", () => {
  it("decodes one case per attribute", () => {
    const flat = flatOf({
      "billing.address.line1": field({
        intent_data_read_path: "billing.address.line1",
        field_display_order: 470,
        render_when_prefilled: true,
        max_input_length: 100,
        html_autocomplete_attribute: "billing address-line1",
        label_localization_key: "line1Label",
        default_label_text: "Address Line 1",
        placeholder_localization_key: "line1Placeholder",
        default_placeholder_text: "Street",
        validation_rule_type: "no_validation",
      }),
    });
    const { fields } = decodeFields(flat);
    expect(fields).toEqual([
      {
        id: "billing.address.line1",
        target: { path: ["payment_method_data", "billing", "address", "line1"] },
        prefillFrom: "billing.address.line1",
        kind: "text",
        order: 470,
        shouldRenderWhenPrefilled: true,
        rules: [{ rule: "required" }, { rule: "max_length", value: 100 }],
        maxLength: 100,
        autocomplete: "billing address-line1",
        label: { key: "line1Label", text: "Address Line 1" },
        placeholder: { key: "line1Placeholder", text: "Street" },
      },
    ]);
  });

  it("applies defaults and skips optional fields", () => {
    const flat = flatOf({
      a: field({}),
      b: field({ is_required: false }),
      c: field({ is_required: "true" }),
    });
    const { fields } = decodeFields(flat);
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({
      order: 1000,
      maxLength: 255,
      shouldRenderWhenPrefilled: false,
    });
    expect(fields[0]?.label.text).toBe("billing.address.line1");
  });

  it("reads the layout row and width ratio, and omits the layout without a usable row", () => {
    const { fields } = decodeFields(
      flatOf({
        a: field({ layout_row_id: "row_1", layout_width_ratio: 2 }),
        b: field({ layout_row_id: "row_1" }),
        c: field({ layout_row_id: "row_1", layout_width_ratio: 9 }),
        d: field({ layout_row_id: "row_1", layout_width_ratio: 1.5 }),
        e: field({ layout_width_ratio: 2 }),
        f: field({ layout_row_id: "r".repeat(65), layout_width_ratio: 2 }),
        g: field({ layout_row_id: "  " }),
      }),
    );
    expect(fields.map((f) => f.layout)).toEqual([
      { row: "row_1", weight: 2 },
      { row: "row_1", weight: 1 },
      { row: "row_1", weight: 1 },
      { row: "row_1", weight: 1 },
      undefined,
      undefined,
      undefined,
    ]);
    expect(fields[4]).not.toHaveProperty("layout");
  });

  it("maps kinds, treats name variants alike, skips card kinds, falls back to text", () => {
    const kinds: [string, string | undefined][] = [
      ["FirstName", "name"],
      ["LastName", "name"],
      ["CardHolderName", "name"],
      ["Email", "email"],
      ["Phone", "phone"],
      ["PhoneCountryCode", "phone_country_code"],
      ["Country", "country"],
      ["State", "state"],
      ["Dropdown", "select"],
      ["DateOfBirth", "date_of_birth"],
      ["CardNumber", undefined],
      ["Cvc", undefined],
      ["CardExpiryMonth", undefined],
      ["CardExpiryYear", undefined],
      ["CardNetwork", undefined],
      ["LanguagePreference", undefined],
      ["Mystery", "text"],
    ];
    for (const [renderType, expected] of kinds) {
      const result = decodeFields(flatOf({ a: field({ field_render_type: renderType }) }));
      expect(result.fields[0]?.kind).toBe(expected);
      expect(result.unknownKinds).toBe(renderType === "Mystery" ? 1 : 0);
    }
  });

  it("prefers extended dropdown options and dedupes", () => {
    const flat = flatOf({
      a: field({
        field_render_type: "Dropdown",
        dropdown_options: ["x"],
        extended_dropdown_options: ["b", "a", "b"],
      }),
      b: field({
        field_render_type: "Dropdown",
        dropdown_options: ["x", "x"],
        extended_dropdown_options: [],
      }),
    });
    const { fields } = decodeFields(flat);
    expect(fields[0]?.options).toEqual(["b", "a"]);
    expect(fields[1]?.options).toEqual(["x"]);
  });

  it("filters country options to CountryAlpha2, normalises, dedupes and counts drops", () => {
    const flat = flatOf({
      c: field({
        field_render_type: "Country",
        confirm_request_write_path: "payment_method_data.billing.address.country",
        dropdown_options: ["AC", "TA", "XK", "UK", "AT", "BE", "BE", " de ", "US", ""],
      }),
    });
    const result = decodeFields(flat);
    expect(result.fields[0]?.options).toEqual(["AT", "BE", "DE", "US"]);
    expect(result.droppedCountries).toBe(4);
  });

  it("bundles the 249 backend countries and none of AC, TA, XK, UK", () => {
    expect(new Set(COUNTRY_ALPHA2).size).toBe(249);
    for (const code of ["AC", "TA", "XK", "UK"]) expect(COUNTRY_ALPHA2).not.toContain(code);
    for (const code of ["US", "GB", "DE", "AX"]) expect(COUNTRY_ALPHA2).toContain(code);
  });

  describe("targets", () => {
    const decodeTarget = (path: string | undefined) =>
      decodeFields(
        flatOf({
          f: field(
            path === undefined
              ? { confirm_request_write_path: undefined }
              : { confirm_request_write_path: path },
          ),
        }),
      );

    it.each([
      ["payment_method_data.billing.address.line1", "billing.address.line1"],
      ["payment_method_data.billing.email", "billing.email"],
      ["payment_method_data.billing.phone.number", "billing.phone.number"],
      ["shipping.address.city", "shipping.address.city"],
      ["shipping.email", "shipping.email"],
      ["email", "email"],
      ["customer.document_details.document_type", "customer.document_details.document_type"],
      ["customer.document_details.document_number", "customer.document_details.document_number"],
    ])("accepts %s", (path, id) => {
      const result = decodeTarget(path);
      expect(result.fields.map((f) => f.id)).toEqual([id]);
      expect(result.rejectedTargets).toBe(0);
    });

    it.each([
      "payment_method_data.card.card_number",
      "payment_method_data.bank_redirect.ideal.bank_name",
      "description",
      "metadata.parking_lot_number",
      "customer.date_of_birth",
      "amount",
      "email",
    ])("keeps %s (the builder's denylist decides, not the decoder)", (path) => {
      const result = decodeTarget(path);
      expect(result.fields).toHaveLength(1);
      expect(result.rejectedTargets).toBe(0);
    });

    it.each([
      "payment_method_data.billing.__proto__.x",
      "shipping.constructor",
      "shipping.prototype.x",
      "",
      "shipping..city",
    ])("rejects the malformed path %s", (path) => {
      const result = decodeTarget(path);
      expect(result.fields).toEqual([]);
      expect(result.rejectedTargets).toBe(1);
      expect(result.events).toEqual([{ event: "target_rejected", id: "f" }]);
    });

    it("rejects a missing write path", () => {
      expect(decodeTarget(undefined).rejectedTargets).toBe(1);
    });
  });

  describe("rules", () => {
    const rulesOf = (attributes: Attributes, base: Attributes = {}) =>
      decodeFields(flatOf({ f: field({ ...base, ...attributes }) }));

    it("puts required first, then max_length, then the type rule", () => {
      const { fields } = rulesOf({
        validation_rule_type: "regex",
        validation_regex_pattern: "^\\d{5}$",
        max_input_length: 12,
      });
      expect(fields[0]?.rules).toEqual([
        { rule: "required" },
        { rule: "max_length", value: 12 },
        { rule: "regex", pattern: "^\\d{5}$" },
      ]);
    });

    it.each([
      ["email", { rule: "email" }],
      ["first_name", { rule: "name" }],
      ["last_name", { rule: "name" }],
      ["phone", { rule: "phone" }],
    ])("maps %s", (ruleType, rule) => {
      expect(rulesOf({ validation_rule_type: ruleType }).fields[0]?.rules[2]).toEqual(rule);
    });

    it("treats empty and no_validation as no rule", () => {
      for (const ruleType of ["", "no_validation", undefined]) {
        expect(rulesOf({ validation_rule_type: ruleType }).fields[0]?.rules).toHaveLength(2);
      }
    });

    it("maps the config's date_of_birth rule explicitly", () => {
      const result = rulesOf({ validation_rule_type: "date_of_birth" });
      expect(result.fields[0]?.rules).toEqual([
        { rule: "required" },
        { rule: "max_length", value: anyNumber() },
        { rule: "date_of_birth" },
      ]);
      expect(result.unknownRules).toBe(0);
    });

    it("keeps required and max_length for an unknown rule id and reports it", () => {
      const result = rulesOf({ validation_rule_type: "mystery_rule" });
      expect(result.fields[0]?.rules).toHaveLength(2);
      expect(result.unknownRules).toBe(1);
      expect(result.events).toEqual([{ event: "rule_unknown", id: "billing.address.line1" }]);
    });

    it.each([
      { name: "too long", pattern: "a".repeat(513) },
      { name: "nested plus", pattern: "^(a+)+$" },
      { name: "nested star", pattern: "^(a*)+$" },
      { name: "star over plus", pattern: "^(a+)*$" },
      { name: "counted", pattern: "^(a+){2,}$" },
      { name: "nested deeper", pattern: "^((a+)b)+$" },
      { name: "invalid", pattern: "(unclosed" },
    ])("drops an unsafe regex: $name", ({ pattern }) => {
      const result = rulesOf({ validation_rule_type: "regex", validation_regex_pattern: pattern });
      expect(result.fields[0]?.rules).toEqual([
        { rule: "required" },
        { rule: "max_length", value: 255 },
      ]);
      expect(result.droppedRegexes).toBe(1);
    });

    it("accepts a pattern of exactly 512 chars, escapes and classes with quantifier characters", () => {
      for (const pattern of ["a".repeat(512), "^[+*(]+$", "^\\(a+\\)+$", "^(ab)+$"]) {
        const result = rulesOf({
          validation_rule_type: "regex",
          validation_regex_pattern: pattern,
        });
        expect(result.droppedRegexes).toBe(0);
      }
    });

    it("keeps an email check when the email pattern is dropped", () => {
      const result = rulesOf({
        field_render_type: "Email",
        validation_rule_type: "regex",
        validation_regex_pattern: "^(a+)+@x$",
      });
      expect(result.fields[0]?.rules).toEqual([
        { rule: "required" },
        { rule: "max_length", value: 255 },
        { rule: "email" },
      ]);
    });

    it("drops a regex rule without a pattern", () => {
      expect(rulesOf({ validation_rule_type: "regex" }).droppedRegexes).toBe(1);
    });
  });

  it("maps the bank select to the bank kind, keeping the config's dropdown for the provider to replace", () => {
    const flat = flatOf({
      "bank_redirect.eps.bank_name": field({
        confirm_request_write_path: "payment_method_data.bank_redirect.eps.bank_name",
        field_render_type: "BankNamesSelect",
        dropdown_options: ["AbnAmro", "Ing"],
      }),
    });
    const { fields, unknownKinds } = decodeFields(flat);
    expect(unknownKinds).toBe(0);
    expect(fields[0]).toMatchObject({
      id: "bank_redirect.eps.bank_name",
      kind: "bank",
      options: ["AbnAmro", "Ing"],
    });
  });
});
