// Maps a payment's status to the public confirm result.
import { type PaymentUpdate, toOpError } from "../api/index.js";
import { classifyPaymentStatus, type PaymentSummary } from "../domain/index.js";
import type { OpError, OpErrorCode } from "../errors/index.js";
import type { ConfirmResult } from "../public/index.js";

export function toResult(
  payment: PaymentSummary,
  update: PaymentUpdate | undefined,
  messages: (code: OpErrorCode) => string,
): ConfirmResult {
  switch (classifyPaymentStatus(payment.status)) {
    case "succeeded": {
      return {
        status: payment.status === "requires_capture" ? "requires_capture" : "succeeded",
        payment,
      };
    }
    case "pending": {
      return { status: "processing", payment };
    }
    case "failed": {
      return {
        status: payment.status === "failed" ? "failed" : "requires_payment_method",
        payment,
        error: declined(update, messages),
      };
    }
    case "closed": {
      return {
        status: "expired",
        payment,
        error: toOpError("session_expired", messages),
      };
    }
    case "action_required": {
      return {
        status: "failed",
        payment,
        error: toOpError("next_action_unsupported", messages),
      };
    }
    case "unconfirmed": {
      return {
        status: "failed",
        payment,
        error: toOpError("api_unexpected_response", messages),
      };
    }
  }
}

function declined(
  update: PaymentUpdate | undefined,
  messages: (code: OpErrorCode) => string,
): OpError {
  return {
    ...toOpError("card_declined", messages),
    ...(update?.declineMessage !== undefined && { message: update.declineMessage }),
    ...(update?.declineCode !== undefined && { declineCode: update.declineCode }),
  };
}
