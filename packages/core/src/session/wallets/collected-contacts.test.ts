// Tests for what the merchant's `collect` takes from the sheet's contacts: only what was asked, never a phone or a customer id.
import { describe, expect, it } from "vitest";

import { markSensitive, revealSensitive } from "../../lib/sensitive.js";
import { collectedContacts } from "./collected-contacts.js";

const VALUES = markSensitive({
  email: "jane@example.test",
  "shipping.email": "jane@example.test",
  "billing.address.first_name": "Jane",
  "billing.phone.number": "5550100",
  "shipping.address.line1": "2 Ship Rd",
  "shipping.phone.number": "5550101",
  customer_id: "c1",
});

const keys = (collect: Parameters<typeof collectedContacts>[1]) =>
  Object.keys(revealSensitive(collectedContacts(VALUES, collect)));

describe("collectedContacts", () => {
  it("takes nothing for an empty collect", () => {
    expect(keys({})).toEqual([]);
  });

  it("takes the email, the billing address and the shipping address each only when asked for", () => {
    expect(keys({ email: true })).toEqual(["email"]);
    expect(keys({ billingAddress: true })).toEqual(["billing.address.first_name"]);
    expect(keys({ shippingAddress: true })).toEqual(["shipping.address.line1"]);
  });
});
