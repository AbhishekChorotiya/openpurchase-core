// Tests for PayPal's entry of E3, through the envelope reader.
import { describe, expect, it } from "vitest";

import { envelope, read, recordedPaypal, sample } from "./session-tokens.fixtures.js";

describe("PayPal session token entry", () => {
  it("reads the PayPal client id from session_token, with currency and intent", () => {
    const paypal = read(sample).tokens?.entries.find(({ wallet }) => wallet === "paypal");
    expect(paypal).toEqual({
      wallet: "paypal",
      connector: "paypal",
      flow: "order",
      clientId: recordedPaypal["session_token"],
      currency: "USD",
      intent: "capture",
    });
  });

  it("marks a PayPal entry without a client id", () => {
    const { tokens } = read(envelope({ ...recordedPaypal, session_token: "" }));
    expect(tokens?.unavailable).toEqual([
      { wallet: "paypal", connector: "paypal", reason: "incomplete" },
    ]);
  });
});
