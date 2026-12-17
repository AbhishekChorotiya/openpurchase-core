// Tests for Apple's payment request: the charge total as the sheet's total, items that add up, and the contact fields.
import { describe, expect, it } from "vitest";

import type { ApplePaySessionTokenEntry } from "../../api/readers/session-tokens.js";
import { appleSheetContacts, buildAppleRequest } from "./apple-request.js";
import type { ChargeTotal } from "./charge-total.js";
import { appleEntry } from "./wallets.fixtures.js";

const LABELS = { total: "Total", subtotal: "Subtotal", shipping: "Shipping", tax: "Tax" };
const CHARGE: ChargeTotal = { minor: 7160, amount: 6540, shipping: 500, tax: 120, exponent: 2 };
type AppleEntryRequest = ApplePaySessionTokenEntry["paymentRequest"];
const wire = (over: Partial<AppleEntryRequest> = {}): AppleEntryRequest => ({
  ...appleEntry().paymentRequest,
  ...over,
});
const NONE = { email: false, phone: false, billingAddress: false, shippingAddress: false };

describe("appleSheetContacts", () => {
  it("asks for nothing when nothing needs it", () => {
    expect(appleSheetContacts(wire(), new Set(), {})).toEqual(NONE);
  });

  it("follows the merchant's collect, which never asks for a phone", () => {
    expect(
      appleSheetContacts(wire(), new Set(), {
        email: true,
        billingAddress: true,
        shippingAddress: true,
      }),
    ).toEqual({ email: true, phone: false, billingAddress: true, shippingAddress: true });
  });

  it("follows the backend's flags, and reads a phone or email in either list", () => {
    expect(
      appleSheetContacts(
        wire({
          required_billing_contact_fields: ["postalAddress"],
          required_shipping_contact_fields: ["phone", "email"],
        }),
        new Set(),
        {},
      ),
    ).toEqual({ email: true, phone: true, billingAddress: true, shippingAddress: false });
  });

  it("follows the form's required fields, a phone of either kind included", () => {
    expect(appleSheetContacts(wire(), new Set(["billingPhone"]), {}).phone).toBe(true);
    expect(appleSheetContacts(wire(), new Set(["shippingPhone", "shipping"]), {})).toMatchObject({
      phone: true,
      shippingAddress: true,
    });
    expect(appleSheetContacts(wire(), new Set(["email", "billing"]), {})).toMatchObject({
      email: true,
      billingAddress: true,
    });
  });
});

describe("buildAppleRequest", () => {
  const build = (over: Partial<AppleEntryRequest> = {}, charge = CHARGE) =>
    buildAppleRequest({ wire: wire(over), charge, contacts: NONE, labels: LABELS });

  it("quotes the charge total, not E3's, with the merchant's label as sent", () => {
    expect(build()).toMatchObject({
      countryCode: "US",
      currencyCode: "USD",
      total: { label: "applepay", type: "final", amount: "71.60" },
    });
  });

  it("lists items that add up to the total, leaving out a zero shipping and tax", () => {
    const request = build();
    expect(request.lineItems).toEqual([
      { label: "Subtotal", type: "final", amount: "65.40" },
      { label: "Shipping", type: "final", amount: "5.00" },
      { label: "Tax", type: "final", amount: "1.20" },
    ]);
    expect(build({}, { ...CHARGE, minor: 6540, shipping: 0, tax: 0 }).lineItems).toEqual([
      { label: "Subtotal", type: "final", amount: "65.40" },
    ]);
  });

  it("writes a currency with no decimals without them", () => {
    const request = build({}, { minor: 6540, amount: 6540, shipping: 0, tax: 0, exponent: 0 });
    expect(request.total.amount).toBe("6540");
  });

  it("falls back to the catalog's total label, and to 3-D Secure for the merchant capabilities", () => {
    expect(
      build({ total: { label: "", amount: "65.40" }, merchant_capabilities: null }),
    ).toMatchObject({
      total: { label: "Total" },
      merchantCapabilities: ["supports3DS"],
    });
  });

  it("passes the networks and capabilities as sent, and leaves the merchant identifier out", () => {
    const request = build({ merchant_capabilities: ["supports3DS", "supportsDebit"] });
    expect(request.supportedNetworks).toEqual(["visa", "masterCard", "amex", "discover"]);
    expect(request.merchantCapabilities).toEqual(["supports3DS", "supportsDebit"]);
    expect(JSON.stringify(request)).not.toContain("merchant_identifier");
    expect(JSON.stringify(request)).not.toContain("mock_merchant_identifier");
  });

  it("names the contact fields, a name with an address and email or phone alone", () => {
    const ask = (contacts: Partial<typeof NONE>) =>
      buildAppleRequest({
        wire: wire(),
        charge: CHARGE,
        contacts: { ...NONE, ...contacts },
        labels: LABELS,
      });
    expect(ask({})).not.toHaveProperty("requiredShippingContactFields");
    expect(ask({})).not.toHaveProperty("requiredBillingContactFields");
    expect(ask({ billingAddress: true })).toMatchObject({
      requiredBillingContactFields: ["postalAddress", "name"],
    });
    expect(ask({ email: true, phone: true })).toMatchObject({
      requiredShippingContactFields: ["email", "phone"],
    });
    expect(ask({ shippingAddress: true, email: true, phone: true })).toMatchObject({
      requiredShippingContactFields: ["postalAddress", "name", "email", "phone"],
    });
  });
});
