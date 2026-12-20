// Tests for where the sheet's collected contacts go in the confirm body: only these targets, never a phone, one writer per target.
import { describe, expect, it } from "vitest";

import { SealedValue } from "../../../forms/sealed.js";
import { markSensitive } from "../../../lib/brand.js";
import { collectedWrites } from "./collected-writes.js";

const view = (writes: ReturnType<typeof collectedWrites>) =>
  writes.map(({ path, value }) => [path.join("."), value.reveal()]);

describe("collectedWrites", () => {
  it("writes nothing without collected contacts", () => {
    expect(collectedWrites(undefined, [])).toEqual([]);
  });

  it("writes the email to the root, the billing address under payment_method_data.billing, the shipping address to the root", () => {
    const collected = markSensitive({
      email: "jane@example.test",
      "billing.address.first_name": "Jane",
      "billing.address.country": "us",
      "shipping.address.line1": "2 Ship Rd",
    });
    expect(view(collectedWrites(collected, []))).toEqual([
      ["email", "jane@example.test"],
      ["payment_method_data.billing.address.first_name", "Jane"],
      ["payment_method_data.billing.address.country", "us"],
      ["shipping.address.line1", "2 Ship Rd"],
    ]);
  });

  it("never writes a phone, a shipping email or a customer target, whatever the ids", () => {
    const collected = markSensitive({
      "billing.phone.number": "5550100",
      "shipping.phone.number": "5550101",
      "shipping.email": "a@b.test",
      customer_id: "c1",
      "customer.id": "c1",
    });
    expect(collectedWrites(collected, [])).toEqual([]);
  });

  it("leaves a target the form already writes to the form", () => {
    const collected = markSensitive({
      email: "jane@example.test",
      "billing.address.line1": "1 Main St",
      "billing.address.city": "Paris",
    });
    const written = [
      { path: ["email"], kind: "email" as const, value: new SealedValue("form@example.test") },
      {
        path: ["payment_method_data", "billing", "address", "line1"],
        kind: "text" as const,
        value: new SealedValue("form line"),
      },
    ];
    expect(collectedWrites(collected, written).map(({ path }) => path.join("."))).toEqual([
      "payment_method_data.billing.address.city",
    ]);
  });

  it("tags each contact with its kind, so only a country is uppercased downstream", () => {
    const collected = markSensitive({
      email: "jane@example.test",
      "billing.address.country": "us",
      "shipping.address.country": "de",
      "billing.address.line1": "1 Main St",
    });
    expect(collectedWrites(collected, []).map(({ path, kind }) => [path.join("."), kind])).toEqual([
      ["email", "email"],
      ["payment_method_data.billing.address.country", "country"],
      ["shipping.address.country", "country"],
      ["payment_method_data.billing.address.line1", "text"],
    ]);
  });

  it("keeps values out of a stringified write", () => {
    const text = JSON.stringify(collectedWrites(markSensitive({ email: "jane@example.test" }), []));
    expect(text).not.toContain("jane@example.test");
  });
});
