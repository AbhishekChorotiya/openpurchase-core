// The localizer: catalog text over config text, country names in the reader's order, one bad code costs one label.
import { describe, expect, it } from "vitest";

import type { FormField } from "../public/form-schema.js";
import type { InternalFormSchema } from "./form-api.js";
import { type FormLabels, localizeFormSchema, localizeProjectionSchema } from "./localize-form.js";

const schema: InternalFormSchema = {
  version: 1,
  paymentMethodType: "card",
  requiresSecureCardFields: true,
  complete: true,
  dependsOnCountry: "billing.address.country",
  fields: [
    {
      id: "billing.address.first_name",
      kind: "name",
      required: true,
      label: { key: "billing.name", text: "Full Name" },
      placeholder: { text: "Name" },
      autocomplete: "given-name",
      maxLength: 50,
      rules: [{ rule: "required" }],
      group: "name",
      scope: "billing",
      layout: { row: "name_row", weight: 2 },
    },
    {
      id: "billing.address.country",
      kind: "country",
      required: true,
      label: { text: "Country" },
      options: [{ value: "AE" }, { value: "BAD" }, { value: "DE" }, { value: "US" }],
      rules: [{ rule: "required" }],
      scope: "billing",
    },
  ],
};

const NAMES: Record<string, string> = { AE: "Zeta", DE: "Alpha", US: "Mid" };
const labels: FormLabels = {
  label: (id, fallback) => (id === "billing.address.first_name" ? "First name" : fallback),
  placeholder: (id) => (id === "billing.address.first_name" ? "Given name" : undefined),
  option: (kind, value) => {
    if (kind !== "country") return undefined;
    if (value === "BAD") throw new RangeError("invalid");
    return NAMES[value];
  },
  compare: (a, b) => a.localeCompare(b),
};

describe("localizeFormSchema", () => {
  const result = localizeFormSchema(schema, labels);
  const [name, country] = result.fields as [FormField, FormField];

  it("resolves labels to strings and drops the internal key", () => {
    expect(name.label).toBe("First name");
    expect(name.placeholder).toBe("Given name");
    // The config's own placeholder text is never shown: a field without a catalog entry has none.
    expect(country).not.toHaveProperty("placeholder");
    expect(JSON.stringify(result)).not.toContain("billing.name");
    expect(country.label).toBe("Country");
    expect(result.complete).toBe(true);
    expect(result.dependsOnCountry).toBe("billing.address.country");
  });

  it("sorts options by label (the value for a bad code, which has none)", () => {
    expect(country.options).toEqual([
      { value: "DE", label: "Alpha" },
      { value: "BAD" },
      { value: "US", label: "Mid" },
      { value: "AE", label: "Zeta" },
    ]);
  });

  it("keeps the order of options that have no names", () => {
    const plain = localizeFormSchema(schema, { ...labels, option: () => undefined });
    expect(plain.fields[1]?.options?.map((option) => option.value)).toEqual([
      "AE",
      "BAD",
      "DE",
      "US",
    ]);
  });

  it("omits the engine's scope and layout from the public schema", () => {
    expect(name).not.toHaveProperty("layout");
    expect(name).not.toHaveProperty("scope");
    expect(country).not.toHaveProperty("scope");
    expect(JSON.stringify(result)).not.toContain("name_row");
  });

  it("keeps the layout, and still drops the scope, in the projection", () => {
    const projected = localizeProjectionSchema(schema, labels);
    const [first, second] = projected.fields;
    expect(first?.layout).toEqual({ row: "name_row", weight: 2 });
    expect(second).not.toHaveProperty("layout");
    expect(JSON.stringify(projected)).not.toContain("scope");
    // Everything but the layout matches the public schema.
    expect(first).toMatchObject(name);
    expect(second).toEqual(country);
  });

  it("is JSON-serializable and has no key or text properties", () => {
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    expect(JSON.stringify(result)).not.toContain('"text"');
  });
});
