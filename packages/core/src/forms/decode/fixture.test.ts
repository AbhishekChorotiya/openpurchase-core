import { describe, expect, it } from "vitest";
import recorded from "../fixtures/sdk-config.card.json" with { type: "json" };
import { decodeFields, type FlatFieldsView } from "./decode.js";

// Decodes the recorded Superposition defaults with every field forced to required, so each recorded attribute shape
// goes through the table once. The fixture is read-only test data from the playground.
function recordedFlat(): FlatFieldsView {
  const defaults: Record<string, unknown> = recorded.raw_configs.default_configs;
  const values = new Map<string, unknown>();
  const bases = new Set<string>();
  for (const [key, value] of Object.entries(defaults)) {
    if (!key.startsWith("dynamic_fields.")) continue;
    const cut = key.lastIndexOf("._");
    const base = key.slice("dynamic_fields.".length, cut);
    bases.add(base);
    values.set(`${base}\n${key.slice(cut + 2)}`, value);
  }
  return {
    bases: () => bases,
    get: (base, attribute) =>
      attribute === "is_required" ? true : values.get(`${base}\n${attribute}`),
  };
}

describe("recorded config", () => {
  const result = decodeFields(recordedFlat(), { intentHasEmail: false });
  const ids = result.fields.map((f) => f.id);

  it("offers only allowlisted billing, shipping, email and document targets", () => {
    expect(ids).toContain("billing.address.line1");
    expect(ids).toContain("billing.email");
    expect(ids).toContain("email");
    expect(ids).toContain("shipping.address.city");
    expect(ids).toContain("customer.document_details.document_number");
    expect(
      ids.every(
        (id) => !id.startsWith("card") && !id.startsWith("metadata") && id !== "description",
      ),
    ).toBe(true);
    expect(result.rejectedTargets).toBeGreaterThan(0);
  });

  it("never decodes the secure card fields", () => {
    expect(ids.filter((id) => id.includes("card"))).toEqual([]);
  });

  it("filters the 252 recorded country options to the backend enum", () => {
    const country = result.fields.find((f) => f.id === "billing.address.country");
    expect(country?.options).toHaveLength(249);
    expect(country?.options).not.toContain("AC");
    expect(result.droppedCountries).toBe(6); // billing and shipping country, 3 each
  });

  it("counts recorded regexes the guard refuses", () => {
    expect(result.droppedRegexes).toBeGreaterThanOrEqual(1);
    const email = result.fields.find((f) => f.id === "billing.email");
    expect(email?.rules.some((r) => r.rule === "email" || r.rule === "regex")).toBe(true);
  });
});
