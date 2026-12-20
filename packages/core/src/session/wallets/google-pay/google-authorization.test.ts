// Tests for the contacts of the sheet: which ids it can fill and what it writes.
import { describe, expect, it } from "vitest";

import { revealSensitive, markSensitive } from "../../../lib/brand.js";
import { type GooglePayAuthorization, googleContacts } from "./google-authorization.js";
import { contactFormValues, contactNeeds } from "../sheet/wallet-contacts.js";

const authorization: GooglePayAuthorization = {
  paymentMethodData: {
    type: "CARD",
    description: "Visa •••• 1111",
    info: {
      cardNetwork: "VISA",
      cardDetails: "1111",
      billingAddress: {
        name: "Jane Q Doe",
        address1: "1 Main St",
        address2: "Apt 2",
        locality: "Springfield",
        administrativeArea: "IL",
        postalCode: "62701",
        countryCode: "US",
        phoneNumber: "+1 (555) 010-0199",
      },
    },
    tokenizationData: { type: "PAYMENT_GATEWAY", token: "tok" },
  },
  email: "jane@example.test",
  shippingAddress: {
    name: "Jane Doe",
    address1: "9 Ship Rd",
    countryCode: "CA",
    phoneNumber: "555-0100",
  },
};

describe("contactNeeds", () => {
  it("names what the sheet must collect for the required ids", () => {
    const needs = contactNeeds([
      "billing.address.first_name",
      "billing.phone.number",
      "email",
      "shipping.address.line1",
    ]);
    expect([...(needs ?? [])].sort()).toEqual(["billing", "billingPhone", "email", "shipping"]);
  });

  it("is none when one required id is a field the sheet cannot fill", () => {
    expect(contactNeeds(["billing.address.city", "billing.phone.country_code"])).toBeUndefined();
    expect(contactNeeds(["customer.date_of_birth"])).toBeUndefined();
  });

  it("needs nothing for no required id", () => {
    expect(contactNeeds([])?.size).toBe(0);
  });
});

describe("the contacts as form values", () => {
  const values = revealSensitive(contactFormValues(googleContacts(markSensitive(authorization))));

  it("splits the name and maps the billing address", () => {
    expect(values).toMatchObject({
      "billing.address.first_name": "Jane",
      "billing.address.last_name": "Q Doe",
      "billing.address.line1": "1 Main St",
      "billing.address.line2": "Apt 2",
      "billing.address.city": "Springfield",
      "billing.address.state": "IL",
      "billing.address.zip": "62701",
      "billing.address.country": "US",
    });
  });

  it("strips the phone number down to the bare number", () => {
    expect(values["billing.phone.number"]).toBe("+15550100199");
    expect(values["shipping.phone.number"]).toBe("5550100");
  });

  it("maps the shipping address and the email to both email inputs, and leaves out what is absent", () => {
    expect(values).toMatchObject({
      "shipping.address.line1": "9 Ship Rd",
      "shipping.address.country": "CA",
      email: "jane@example.test",
      "shipping.email": "jane@example.test",
    });
    expect(values).not.toHaveProperty("shipping.address.line2");
    expect(values).not.toHaveProperty("billing.address.line3");
  });

  it("never carries the token", () => {
    expect(JSON.stringify(values)).not.toContain("tok");
  });
});
