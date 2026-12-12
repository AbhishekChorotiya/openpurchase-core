import { describe, expect, it } from "vitest";
import { decodeFields, type FlatFieldsView } from "./decode.js";
import { COUNTRY_ALPHA2 } from "./country-alpha2.js";

type Attrs = Record<string, unknown>;

function flatOf(bases: Record<string, Attrs>): FlatFieldsView {
  return {
    bases: () => Object.keys(bases),
    get: (base, attribute) => bases[base]?.[attribute],
  };
}

function field(overrides: Attrs): Attrs {
  return {
    is_required: true,
    confirm_request_write_path: "payment_method_data.billing.address.line1",
    field_render_type: "Generic",
    ...overrides,
  };
}

const NO_EMAIL = { intentHasEmail: false };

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
    const { fields } = decodeFields(flat, NO_EMAIL);
    expect(fields).toEqual([
      {
        id: "billing.address.line1",
        target: { path: ["payment_method_data", "billing", "address", "line1"] },
        prefillFrom: "billing.address.line1",
        kind: "text",
        order: 470,
        renderWhenPrefilled: true,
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
    const { fields } = decodeFields(flat, NO_EMAIL);
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ order: 1000, maxLength: 255, renderWhenPrefilled: false });
    expect(fields[0]?.label.text).toBe("billing.address.line1");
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
      ["CardNumber", undefined],
      ["Cvc", undefined],
      ["CardExpiryMonth", undefined],
      ["CardExpiryYear", undefined],
      ["CardNetwork", undefined],
      ["LanguagePreference", undefined],
      ["Mystery", "text"],
    ];
    for (const [renderType, expected] of kinds) {
      const result = decodeFields(
        flatOf({ a: field({ field_render_type: renderType }) }),
        NO_EMAIL,
      );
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
    const { fields } = decodeFields(flat, NO_EMAIL);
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
    const result = decodeFields(flat, NO_EMAIL);
    expect(result.fields[0]?.options).toEqual(["AT", "BE", "DE", "US"]);
    expect(result.droppedCountries).toBe(4);
  });

  it("bundles the 249 backend countries and none of AC, TA, XK, UK", () => {
    expect(new Set(COUNTRY_ALPHA2).size).toBe(249);
    for (const code of ["AC", "TA", "XK", "UK"]) expect(COUNTRY_ALPHA2).not.toContain(code);
    for (const code of ["US", "GB", "DE", "AX"]) expect(COUNTRY_ALPHA2).toContain(code);
  });

  describe("targets", () => {
    const decodeTarget = (path: string | undefined, options = NO_EMAIL) =>
      decodeFields(
        flatOf({
          f: field(
            path === undefined
              ? { confirm_request_write_path: undefined }
              : { confirm_request_write_path: path },
          ),
        }),
        options,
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
      "payment_method_data.billing",
      "description",
      "metadata.parking_lot_number",
      "order_details.0.product_name",
      "customer.date_of_birth",
      "customer.id",
      "customer.document_details",
      "amount",
      "shipping",
      "payment_method_data.billing.__proto__.x",
      "shipping.constructor",
      "shipping.prototype.x",
      "email.x",
      "",
      "shipping..city",
    ])("rejects %s", (path) => {
      const result = decodeTarget(path);
      expect(result.fields).toEqual([]);
      expect(result.rejectedTargets).toBe(1);
      expect(result.events).toEqual([{ event: "target_rejected", id: "f" }]);
    });

    it("rejects a missing write path", () => {
      expect(decodeTarget(undefined).rejectedTargets).toBe(1);
    });

    it("rejects root email only when the intent already has one", () => {
      expect(decodeTarget("email", { intentHasEmail: true }).rejectedTargets).toBe(1);
      expect(decodeTarget("email", NO_EMAIL).fields).toHaveLength(1);
      // billing email is not affected
      expect(
        decodeTarget("payment_method_data.billing.email", { intentHasEmail: true }).fields,
      ).toHaveLength(1);
    });
  });

  describe("rules", () => {
    const rulesOf = (attrs: Attrs, base: Attrs = {}) =>
      decodeFields(flatOf({ f: field({ ...base, ...attrs }) }), NO_EMAIL);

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

    it("keeps required and max_length for an unknown rule id and reports it", () => {
      const result = rulesOf({ validation_rule_type: "date_of_birth" });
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
      { name: "invalid under u", pattern: "\\p{Nope}" },
    ])("drops an unsafe regex: $name", ({ pattern }) => {
      const result = rulesOf({ validation_rule_type: "regex", validation_regex_pattern: pattern });
      expect(result.fields[0]?.rules).toEqual([
        { rule: "required" },
        { rule: "max_length", value: 255 },
      ]);
      expect(result.droppedRegexes).toBe(1);
    });

    it("accepts a pattern of exactly 512 chars, escapes and classes with quantifier characters", () => {
      for (const pattern of ["a".repeat(512), "^[+*(]+$", "^\\(a+\\)+$", "^(ab)+$", "^(a|b)*$"]) {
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
});
