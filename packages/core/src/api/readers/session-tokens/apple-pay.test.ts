// Tests for Apple Pay's entry of E3, through the envelope reader.
import { describe, expect, it } from "vitest";

import {
  envelope,
  objectAt,
  read,
  recordedApple,
  sample,
  without,
} from "./session-tokens.fixtures.js";

describe("Apple Pay session token entry", () => {
  it("maps Apple's entry to the SDK's sheet and keeps the merchant session as sent", () => {
    const apple = read(sample).tokens?.entries.find(({ wallet }) => wallet === "apple_pay");
    expect(apple).toEqual({
      wallet: "apple_pay",
      connector: "stripe",
      flow: "direct",
      merchantSession: recordedApple["session_token_data"],
      sheet: {
        countryCode: "US",
        currencyCode: "USD",
        totalLabel: "applepay",
        totalAmount: "65.40",
        merchantCapabilities: ["supports3DS"],
        supportedNetworks: ["visa", "masterCard", "amex", "discover"],
        requiredBillingContactFields: [],
        requiredShippingContactFields: [],
        isRecurring: false,
      },
    });
  });

  it("marks a delayed Apple Pay entry", () => {
    const { tokens } = read(
      envelope({
        ...recordedApple,
        connector: "trustpay",
        delayed_session_token: true,
        session_token_data: null,
      }),
    );
    expect(tokens?.unavailable).toEqual([
      { wallet: "apple_pay", connector: "trustpay", reason: "delayed_session" },
    ]);
  });

  it("marks Apple Pay without a merchant session, with a third-party SDK secret, or without a usable request", () => {
    const withoutSession = without(recordedApple, "session_token_data");
    const withoutRequest = without(recordedApple, "payment_request_data");
    const request = objectAt(recordedApple, "payment_request_data");
    const { tokens } = read(
      envelope(
        withoutSession,
        { ...recordedApple, connector: "b", session_token_data: null },
        { ...recordedApple, connector: "c", session_token_data: {} },
        { ...recordedApple, connector: "d", session_token_data: { secrets: { display: "x" } } },
        { ...withoutRequest, connector: "e" },
        {
          ...recordedApple,
          connector: "f",
          payment_request_data: { ...request, country_code: "" },
        },
        {
          ...recordedApple,
          connector: "g",
          payment_request_data: { ...request, supported_networks: [] },
        },
      ),
    );
    expect(tokens?.entries).toEqual([]);
    expect(tokens?.unavailable.map(({ connector, reason }) => [connector, reason])).toEqual([
      ["b", "no_session_token"],
      ["c", "no_session_token"],
      ["d", "third_party_sdk"],
      ["e", "incomplete"],
      ["f", "incomplete"],
      ["g", "incomplete"],
      ["stripe", "no_session_token"],
    ]);
  });

  it("reads a recurring request as a flag, and ignores the backend's null for it", () => {
    const request = objectAt(recordedApple, "payment_request_data");
    const recurring = (value: unknown) =>
      read(
        envelope({
          ...recordedApple,
          payment_request_data: { ...request, recurring_payment_request: value },
        }),
      ).tokens?.entries[0];
    const flag = (entry: ReturnType<typeof recurring>) =>
      entry?.wallet === "apple_pay" && entry.sheet.isRecurring;
    expect(flag(recurring({ payment_description: "x" }))).toBe(true);
    expect(flag(recurring(null))).toBe(false);
  });
});
