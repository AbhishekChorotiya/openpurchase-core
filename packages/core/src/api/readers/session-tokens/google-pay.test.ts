// Tests for Google Pay's entry of E3, through the envelope reader.
import { describe, expect, it } from "vitest";

import { envelope, firstOf, read, recordedGoogle, sample } from "./session-tokens.fixtures.js";

describe("Google Pay session token entry", () => {
  it("maps Google's entry to camelCase and a generic tokenization record, leaving secrets out", () => {
    const google = read(sample).tokens?.entries.find(({ wallet }) => wallet === "google_pay");
    expect(google).toEqual({
      wallet: "google_pay",
      connector: "stripe",
      flow: "direct",
      sheet: {
        merchantName: "stripe",
        merchantId: "mock_merchant_id",
        isShippingAddressRequired: false,
        isShippingPhoneRequired: false,
        isEmailRequired: false,
        allowedPaymentMethods: [
          {
            type: "CARD",
            allowedAuthMethods: ["PAN_ONLY", "CRYPTOGRAM_3DS"],
            allowedCardNetworks: ["AMEX", "DISCOVER", "INTERAC", "JCB", "MASTERCARD", "VISA"],
            billingAddressRequired: false,
            isBillingPhoneRequired: false,
            tokenizationType: "PAYMENT_GATEWAY",
            tokenizationParameters: {
              gateway: "stripe",
              "stripe:version": "2018-10-31",
              "stripe:publishableKey": "mock_stripe:publishableKey",
            },
          },
        ],
        countryCode: "US",
        currencyCode: "USD",
        totalPrice: "65.40",
      },
    });
  });

  it("renames the other tokenization parameters and leaves out the backend's nulls", () => {
    const method = firstOf(recordedGoogle, "allowed_payment_methods");
    const entry = {
      ...recordedGoogle,
      allowed_payment_methods: [
        {
          ...method,
          tokenization_specification: {
            type: "PAYMENT_GATEWAY",
            parameters: {
              gateway: "adyen",
              gateway_merchant_id: "m1",
              protocol_version: "ECv2",
              "stripe:version": null,
            },
          },
        },
      ],
    };
    const google = read(envelope(entry)).tokens?.entries[0];
    expect(google?.wallet === "google_pay" && google.sheet.allowedPaymentMethods[0]).toMatchObject({
      tokenizationParameters: {
        gateway: "adyen",
        gatewayMerchantId: "m1",
        protocolVersion: "ECv2",
      },
    });
    expect(JSON.stringify(google)).not.toContain("null");
    expect(JSON.stringify(google)).not.toContain("stripe:version");
  });

  it("reads both untagged Google Pay variants: the full sheet and the delayed marker", () => {
    const delayed = {
      wallet_name: "google_pay",
      delayed_session_token: true,
      connector: "payme",
      sdk_next_action: { next_action: "confirm" },
    };
    const { tokens, issues } = read(envelope(recordedGoogle, delayed));
    expect(tokens?.entries.map(({ wallet }) => wallet)).toEqual(["google_pay"]);
    expect(tokens?.unavailable).toEqual([
      { wallet: "google_pay", connector: "payme", reason: "delayed_session" },
    ]);
    expect(issues).toEqual([]);
  });
});
