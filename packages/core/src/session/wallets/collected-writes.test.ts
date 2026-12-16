// Tests for what `collect` writes into the confirm: only what was asked, only these targets, one writer per target.
import { describe, expect, it } from "vitest";

import { SealedValue } from "../../forms/sealed.js";
import { markSensitive } from "../../lib/sensitive.js";
import { collectedWrites } from "./collected-writes.js";

const VALUES = markSensitive({
  email: "jane@example.test",
  "shipping.email": "jane@example.test",
  "billing.address.first_name": "Jane",
  "billing.address.line1": "1 Main St",
  "billing.address.country": "us",
  "billing.phone.number": "5550100",
  "shipping.address.first_name": "Jo",
  "shipping.address.line1": "2 Ship Rd",
  "shipping.phone.number": "5550101",
});

const view = (writes: ReturnType<typeof collectedWrites>) =>
  writes.map(({ path, value }) => [path.join("."), value.reveal()]);

describe("collectedWrites", () => {
  it("writes nothing for an empty collect", () => {
    expect(collectedWrites(VALUES, {}, [])).toEqual([]);
  });

  it("writes the email to the root only", () => {
    expect(view(collectedWrites(VALUES, { email: true }, []))).toEqual([
      ["email", "jane@example.test"],
    ]);
  });

  it("writes the billing address, with its name, under payment_method_data.billing and never a phone", () => {
    expect(view(collectedWrites(VALUES, { billingAddress: true }, []))).toEqual([
      ["payment_method_data.billing.address.first_name", "Jane"],
      ["payment_method_data.billing.address.line1", "1 Main St"],
      ["payment_method_data.billing.address.country", "us"],
    ]);
  });

  it("writes the shipping address, with its name, to the root shipping and never a phone or an email", () => {
    expect(view(collectedWrites(VALUES, { shippingAddress: true }, []))).toEqual([
      ["shipping.address.first_name", "Jo"],
      ["shipping.address.line1", "2 Ship Rd"],
    ]);
  });

  it("leaves a target the form already writes to the form", () => {
    const written = [
      { path: ["email"], value: new SealedValue("form@example.test") },
      {
        path: ["payment_method_data", "billing", "address", "line1"],
        value: new SealedValue("form line"),
      },
    ];
    const writes = collectedWrites(VALUES, { email: true, billingAddress: true }, written);
    expect(writes.map(({ path }) => path.join("."))).toEqual([
      "payment_method_data.billing.address.first_name",
      "payment_method_data.billing.address.country",
    ]);
  });

  it("never reaches a customer target, whatever the ids", () => {
    const all = collectedWrites(
      markSensitive({ customer_id: "c1", "customer.id": "c1", email: "a@b.test" }),
      { email: true, billingAddress: true, shippingAddress: true },
      [],
    );
    expect(view(all)).toEqual([["email", "a@b.test"]]);
  });

  it("keeps values out of a stringified write", () => {
    const text = JSON.stringify(collectedWrites(VALUES, { email: true }, []));
    expect(text).not.toContain("jane@example.test");
  });
});
