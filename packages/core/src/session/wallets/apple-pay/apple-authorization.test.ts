// Tests for the Apple sheet's authorization: its contacts as form values and its token as the confirm body's wire form.
import { describe, expect, it } from "vitest";

import { markSensitive, revealSensitive } from "../../../lib/brand.js";
import { type ApplePayAuthorization, appleContacts, appleToken } from "./apple-authorization.js";
import { contactFormValues } from "../sheet/wallet-contacts.js";

const authorization: ApplePayAuthorization = {
  paymentData: '{"version":"EC_v1","data":"tok_SENTINEL","header":{"publicKeyHash":"é"}}',
  paymentMethod: { displayName: "Visa 1111", network: "Visa", type: "debit" },
  transactionIdentifier: "txn_1",
  billingContact: {
    givenName: "Jane",
    familyName: "Q Doe",
    addressLines: ["1 Main St", "Apt 2", "Floor 3", "Door 4"],
    locality: "Springfield",
    administrativeArea: "IL",
    postalCode: "62701",
    countryCode: "us",
    phoneNumber: "+1 555 000 0000",
  },
  shippingContact: {
    givenName: "Jan",
    familyName: "Doe",
    addressLines: ["9 Ship Rd"],
    subLocality: "Old Town",
    countryCode: "ca",
    emailAddress: "jane@example.test",
    phoneNumber: "+1 (555) 010-0199",
  },
};

const valuesOf = (given: ApplePayAuthorization) =>
  revealSensitive(contactFormValues(appleContacts(markSensitive(given))));

describe("appleContacts", () => {
  const values = valuesOf(authorization);

  it("reads the billing address from the billing contact, with the names as Apple split them", () => {
    expect(values).toMatchObject({
      "billing.address.first_name": "Jane",
      "billing.address.last_name": "Q Doe",
      "billing.address.line1": "1 Main St",
      "billing.address.line2": "Apt 2",
      "billing.address.line3": "Floor 3, Door 4",
      "billing.address.city": "Springfield",
      "billing.address.state": "IL",
      "billing.address.zip": "62701",
    });
  });

  it("upper-cases the country code", () => {
    expect(values["billing.address.country"]).toBe("US");
    expect(values["shipping.address.country"]).toBe("CA");
  });

  it("reads the shipping address, the email and the phone from the shipping contact", () => {
    expect(values).toMatchObject({
      "shipping.address.first_name": "Jan",
      "shipping.address.line1": "9 Ship Rd",
      "shipping.address.city": "Old Town",
      email: "jane@example.test",
      "shipping.email": "jane@example.test",
      "shipping.phone.number": "+15550100199",
      "billing.phone.number": "+15550100199",
    });
    expect(values).not.toHaveProperty("shipping.address.line2");
  });

  it("gives nothing for a contact the sheet did not return", () => {
    expect(
      valuesOf({
        paymentData: "{}",
        paymentMethod: { displayName: "", network: "", type: "" },
        transactionIdentifier: "t",
      }),
    ).toEqual({});
  });

  it("never carries the token", () => {
    expect(JSON.stringify(values)).not.toContain("tok_SENTINEL");
  });
});

describe("appleToken", () => {
  it("is the token as Apple gave it, without the contacts", () => {
    expect(appleToken(markSensitive(authorization))).toEqual({
      paymentData: authorization.paymentData,
      paymentMethod: { displayName: "Visa 1111", network: "Visa", type: "debit" },
      transactionIdentifier: "txn_1",
    });
    expect(JSON.stringify(appleToken(markSensitive(authorization)))).not.toContain(
      "jane@example.test",
    );
  });
});
