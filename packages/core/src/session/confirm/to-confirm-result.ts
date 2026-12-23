// Maps a payment's status to the public confirm result. A failed card payment is `card_declined`; every other method
// (a wallet included), and a payment whose method is not known (E5 names none, or a completed session that never
// confirmed), is `payment_failed` (ADR-059).
import { CARD_ROW } from "../../api/methods/registry.js";
import type { PaymentUpdate } from "../../api/readers/payment.js";
import { toOpError } from "../../api/failures/map-api-failure.js";
import { classifyPaymentStatus } from "../../domain/payment-status.js";
import type { PaymentSummary } from "../../domain/payment.js";
import type { OpError } from "../../errors/op-error.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { ConfirmResult } from "../../public/payment-session.js";

export function toConfirmResult(
  payment: PaymentSummary,
  update: PaymentUpdate | undefined,
  messages: (code: OpErrorCode) => string,
  // The backend `payment_method` of the payment; undefined where the caller does not know it.
  category: string | undefined,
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
        error: declined(
          update,
          category === CARD_ROW.category ? "card_declined" : "payment_failed",
          messages,
        ),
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
  code: "card_declined" | "payment_failed",
  messages: (code: OpErrorCode) => string,
): OpError {
  return {
    ...toOpError(code, messages),
    ...(update?.declineMessage !== undefined && { message: update.declineMessage }),
    ...(update?.declineCode !== undefined && { declineCode: update.declineCode }),
  };
}
