// Tests for the failure code by payment method.
import { describe, expect, it } from "vitest";

import type { PaymentUpdate } from "../../api/readers/payment.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { PaymentSummary } from "../../domain/payment.js";
import { toConfirmResult } from "./to-confirm-result.js";

const messages = (code: OpErrorCode): string => `msg:${code}`;
const payment: PaymentSummary = { id: "pay_1", status: "failed", amount: 100, kind: "payment" };
const update: PaymentUpdate = {
  status: "failed",
  amount: 100,
  currency: "usd",
  declineCode: "UE_9000",
  declineMessage: "Declined.",
};

describe("toConfirmResult failures", () => {
  it("is card_declined for a card", () => {
    expect(toConfirmResult(payment, update, messages, "card")).toMatchObject({
      status: "failed",
      error: { type: "card_error", code: "card_declined", declineCode: "UE_9000" },
    });
  });

  it.each(["wallet", "bank_redirect", "pay_later", "upi"])(
    "is payment_failed for %s, with the decline code and text carried",
    (category) => {
      expect(toConfirmResult(payment, update, messages, category)).toMatchObject({
        status: "failed",
        error: {
          type: "payment_error",
          code: "payment_failed",
          declineCode: "UE_9000",
          message: "Declined.",
        },
      });
    },
  );

  it("is payment_failed with the catalog text when the method is unknown and there is no update", () => {
    expect(toConfirmResult(payment, undefined, messages, undefined)).toMatchObject({
      error: { code: "payment_failed", message: "msg:payment_failed" },
    });
  });

  it("keeps requires_payment_method for a payment that can be retried", () => {
    const retry: PaymentSummary = { ...payment, status: "requires_payment_method" };
    expect(toConfirmResult(retry, update, messages, "wallet")).toMatchObject({
      status: "requires_payment_method",
      error: { code: "payment_failed" },
    });
  });
});
