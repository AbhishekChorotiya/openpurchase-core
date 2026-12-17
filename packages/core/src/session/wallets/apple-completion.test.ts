// Tests for the answer the Apple sheet gets when the payment ends.
import { describe, expect, it } from "vitest";

import type { ConfirmResult } from "../../public/payment-session.js";
import { appleError, toAppleCompletion } from "./apple-completion.js";

const messages = (code: string): string => `msg:${code}`;
const PAYMENT = {
  id: "pay_1",
  status: "requires_payment_method",
  amount: 100,
  currency: "USD",
  kind: "payment",
} as const;
const resultOf = (status: ConfirmResult["status"], code?: "card_declined" | "payment_failed") =>
  ({
    status,
    payment: PAYMENT,
    ...(code && { error: { type: "card_error", code, message: "x", isRetryable: false } }),
  }) as ConfirmResult;

describe("toAppleCompletion", () => {
  it("is a success for a result without an error, a next action included", () => {
    expect(toAppleCompletion(resultOf("succeeded"), messages)).toEqual({ status: "success" });
    expect(toAppleCompletion(resultOf("processing"), messages)).toEqual({ status: "success" });
  });

  it.each([
    ["requires_payment_method", "card_declined"],
    ["failed", "payment_failed"],
  ] as const)("is a failure with the catalog's text for %s", (status, code) => {
    expect(toAppleCompletion(resultOf(status, code), messages)).toEqual({
      status: "failure",
      errors: [{ code: "unknown", message: `msg:${code}` }],
    });
  });
});

describe("appleError", () => {
  it("never carries backend text, only the catalog's", () => {
    expect(appleError("network_timeout", messages)).toEqual({
      status: "failure",
      errors: [{ code: "unknown", message: "msg:network_timeout" }],
    });
  });
});
