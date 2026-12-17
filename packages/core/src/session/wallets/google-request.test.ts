// Tests for the Google request builder, over the recorded E3 Google Pay entry.
import { describe, expect, it } from "vitest";

import { chargeTotal } from "./charge-total.js";
import { buildGoogleRequest, googleEnvironment, sheetContacts } from "./google-request.js";
import { googleEntry, INTENT_AMOUNT, paymentUpdate } from "./wallets.fixtures.js";

const LABELS = { total: "Total", subtotal: "Subtotal", shipping: "Shipping", tax: "Tax" };

function request(
  over: {
    update?: object;
    entry?: object;
    needs?: string[];
    collect?: object;
    confirmation?: "auto" | "manual";
  } = {},
) {
  const { sheet } = googleEntry(over.entry);
  const quote = {
    totalPrice: sheet.transaction_info.total_price,
    currencyCode: sheet.transaction_info.currency_code,
  };
  const charge = chargeTotal(paymentUpdate(over.update), quote, INTENT_AMOUNT);
  if (!charge.ok) throw new Error(charge.error);
  const needs = new Set(over.needs as never[] | undefined);
  const contacts = sheetContacts(sheet, needs, over.collect ?? {});
  return {
    request: buildGoogleRequest({
      sheet,
      charge: charge.value,
      contacts,
      labels: LABELS,
      confirmation: over.confirmation ?? "auto",
    }),
    contacts,
  };
}

describe("buildGoogleRequest", () => {
  it("builds the recorded entry as Google's camelCase request, keys with a colon as sent", () => {
    expect(request().request).toEqual({
      apiVersion: 2,
      apiVersionMinor: 0,
      allowedPaymentMethods: [
        {
          type: "CARD",
          parameters: {
            allowedAuthMethods: ["PAN_ONLY", "CRYPTOGRAM_3DS"],
            allowedCardNetworks: ["AMEX", "DISCOVER", "INTERAC", "JCB", "MASTERCARD", "VISA"],
            billingAddressRequired: false,
          },
          tokenizationSpecification: {
            type: "PAYMENT_GATEWAY",
            parameters: {
              gateway: "stripe",
              "stripe:version": "2018-10-31",
              "stripe:publishableKey": "mock_stripe:publishableKey",
            },
          },
        },
      ],
      merchantInfo: { merchantName: "stripe", merchantId: "mock_merchant_id" },
      transactionInfo: {
        countryCode: "US",
        currencyCode: "USD",
        totalPriceStatus: "FINAL",
        totalPrice: "65.40",
        totalPriceLabel: "Total",
        displayItems: [{ label: "Subtotal", type: "SUBTOTAL", price: "65.40", status: "FINAL" }],
      },
      callbackIntents: ["PAYMENT_AUTHORIZATION"],
    });
  });

  it("shows the charge total with shipping and tax as display items that add up", () => {
    const { request: built } = request({
      update: { shippingCost: 500, orderTaxAmount: 120, netAmount: 7160 },
    });
    const { transactionInfo } = built;
    expect(transactionInfo.totalPrice).toBe("71.60");
    expect(transactionInfo.displayItems.map(({ type, price }) => [type, price])).toEqual([
      ["SUBTOTAL", "65.40"],
      ["LINE_ITEM", "5.00"],
      ["TAX", "1.20"],
    ]);
    const cents = transactionInfo.displayItems.reduce(
      (sum, { price }) => sum + Number(price.replace(".", "")),
      0,
    );
    expect(cents).toBe(7160);
  });

  it("never asks Google for a live repricing", () => {
    const { request: built } = request({ collect: { email: true } });
    expect(built.callbackIntents).toEqual(["PAYMENT_AUTHORIZATION"]);
    expect(built).not.toHaveProperty("paymentDataCallbacks");
    expect(built).not.toHaveProperty("shippingOptionParameters");
  });

  it("asks for no callback intent in manual confirmation", () => {
    expect(request({ confirmation: "manual" }).request.callbackIntents).toEqual([]);
  });

  it("drops the nulls the backend sends for absent optionals", () => {
    const { request: built } = request({
      entry: { merchant_info: { merchant_id: null, merchant_name: "Shop" } },
    });
    expect(built.merchantInfo).toEqual({ merchantName: "Shop" });
    expect(JSON.stringify(built)).not.toContain("null");
  });
});

describe("buildGoogleRequest country", () => {
  it("leaves the country out when the backend has none", () => {
    const { sheet } = googleEntry();
    const { request: built } = request({
      entry: { transaction_info: { ...sheet.transaction_info, country_code: "" } },
    });
    expect(built.transactionInfo).not.toHaveProperty("countryCode");
  });
});

describe("sheetContacts", () => {
  it("asks for nothing the flags and the form do not need", () => {
    expect(request().contacts).toEqual({
      email: false,
      billing: false,
      billingPhone: false,
      shipping: false,
      shippingPhone: false,
    });
  });

  it("takes the server's flags", () => {
    const { contacts, request: built } = request({
      entry: {
        email_required: true,
        shipping_address_required: true,
        shipping_address_parameters: { phone_number_required: true },
      },
    });
    expect(contacts).toMatchObject({ email: true, shipping: true, shippingPhone: true });
    expect(built).toMatchObject({
      emailRequired: true,
      shippingAddressRequired: true,
      shippingAddressParameters: { phoneNumberRequired: true },
    });
  });

  it("forces the billing address, with its phone, for a required billing phone", () => {
    const { request: built } = request({ needs: ["billingPhone"] });
    expect(built.allowedPaymentMethods[0]).toMatchObject({
      parameters: {
        billingAddressRequired: true,
        billingAddressParameters: { format: "FULL", phoneNumberRequired: true },
      },
    });
  });

  it("adds the merchant's collect options, and ignores a shipping phone without a shipping address", () => {
    const { contacts } = request({
      collect: { email: true, billingAddress: true },
      entry: { shipping_address_parameters: { phone_number_required: true } },
    });
    expect(contacts).toMatchObject({
      email: true,
      billing: true,
      shipping: false,
      shippingPhone: false,
    });
  });
});

describe("sheetContacts collect", () => {
  it("asks for a shipping address, with its phone only where the server or the form needs it", () => {
    const { contacts } = request({ collect: { shippingAddress: true } });
    expect(contacts).toMatchObject({ shipping: true, shippingPhone: false });
    const withPhone = request({
      collect: { shippingAddress: true },
      entry: { shipping_address_parameters: { phone_number_required: true } },
    });
    expect(withPhone.contacts.shippingPhone).toBe(true);
    expect(withPhone.request).toMatchObject({
      shippingAddressRequired: true,
      shippingAddressParameters: { phoneNumberRequired: true },
    });
  });

  it("never asks for a phone because of collect", () => {
    const { contacts } = request({ collect: { email: true, billingAddress: true } });
    expect(contacts).toMatchObject({ billingPhone: false, shippingPhone: false });
  });
});

describe("googleEnvironment", () => {
  it.each([
    ["production", "pk_prd_abc", "PRODUCTION"],
    ["production", "pk_snd_abc", "TEST"],
    ["production", "pk_dev_abc", "TEST"],
    ["test", "pk_prd_abc", "TEST"],
    ["test", "pk_snd_abc", "TEST"],
  ] as const)("a %s build with %s runs %s", (build, publishableKey, expected) => {
    expect(googleEnvironment({ build, publishableKey })).toBe(expected);
  });
});
