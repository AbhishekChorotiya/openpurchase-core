// Tests for the completion table: what the sheet is told for each outcome.
import { describe, expect, it } from "vitest";

import { toOpError } from "../../../api/failures/map-api-failure.js";
import type { OpErrorCode } from "../../../errors/codes.js";
import type { ConfirmResult } from "../../../public/payment-session.js";
import { toGoogleCompletion } from "./google-completion.js";

const messages = (code: OpErrorCode): string => `msg:${code}`;
const payment = {
  id: "pay_1",
  status: "requires_confirmation",
  amount: 1,
  kind: "payment",
} as const;

const failing = (
  status: "failed" | "requires_payment_method" | "expired" | "unknown",
  code: OpErrorCode,
): ConfirmResult => ({
  status,
  payment,
  // The backend's own text must never reach the sheet.
  error: { ...toOpError(code, messages), message: "backend text for jane@example.test" },
});

describe("toGoogleCompletion", () => {
  it.each(["succeeded", "processing", "requires_capture"] as const)(
    "closes the sheet for %s",
    (status) => {
      expect(toGoogleCompletion({ status, payment }, messages)).toEqual({
        transactionState: "SUCCESS",
      });
    },
  );

  it("keeps the sheet open for a declined card so the customer can pick another", () => {
    expect(
      toGoogleCompletion(failing("requires_payment_method", "card_declined"), messages),
    ).toEqual({
      transactionState: "ERROR",
      error: {
        intent: "PAYMENT_AUTHORIZATION",
        reason: "PAYMENT_DATA_INVALID",
        message: "msg:card_declined",
      },
    });
  });

  it("keeps the sheet open for a declined wallet payment, which is payment_failed", () => {
    expect(
      toGoogleCompletion(failing("requires_payment_method", "payment_failed"), messages),
    ).toEqual({
      transactionState: "ERROR",
      error: {
        intent: "PAYMENT_AUTHORIZATION",
        reason: "PAYMENT_DATA_INVALID",
        message: "msg:payment_failed",
      },
    });
  });

  it.each([
    ["requires_payment_method", "wallet_amount_mismatch"],
    ["requires_payment_method", "field_required"],
    ["failed", "payment_failed"],
    ["expired", "session_expired"],
    ["unknown", "payment_outcome_unknown"],
  ] as const)(
    "closes the sheet with OTHER_ERROR for %s / %s, with the catalog text",
    (status, code) => {
      expect(toGoogleCompletion(failing(status, code), messages)).toEqual({
        transactionState: "ERROR",
        error: { intent: "PAYMENT_AUTHORIZATION", reason: "OTHER_ERROR", message: `msg:${code}` },
      });
    },
  );
});
