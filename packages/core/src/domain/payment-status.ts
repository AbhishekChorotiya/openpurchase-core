// Payment status values and how they map to the SDK's flow classes.
import { typedKeys } from "../lib/narrow.js";

/** Status of a payment, as the backend reports it. */
export type PaymentStatus =
  | "succeeded"
  | "failed"
  | "cancelled"
  | "cancelled_post_capture"
  | "processing"
  | "requires_customer_action"
  | "requires_merchant_action"
  | "requires_payment_method"
  | "requires_confirmation"
  | "requires_capture"
  | "partially_captured"
  | "partially_captured_and_capturable"
  | "partially_authorized_and_requires_capture"
  | "partially_captured_and_processing"
  | "conflicted"
  | "expired"
  | "review";

export type PaymentStatusClass =
  "succeeded" | "pending" | "action_required" | "failed" | "closed" | "unconfirmed";

const STATUS_CLASSES: Readonly<Record<PaymentStatus, PaymentStatusClass>> = {
  succeeded: "succeeded",
  requires_capture: "succeeded",
  partially_captured: "succeeded",
  partially_captured_and_capturable: "succeeded",
  partially_authorized_and_requires_capture: "succeeded",
  processing: "pending",
  partially_captured_and_processing: "pending",
  requires_merchant_action: "pending",
  review: "pending",
  requires_customer_action: "action_required",
  requires_payment_method: "failed",
  failed: "failed",
  cancelled: "closed",
  cancelled_post_capture: "closed",
  expired: "closed",
  conflicted: "closed",
  requires_confirmation: "unconfirmed",
};

export const PAYMENT_STATUSES: readonly PaymentStatus[] = Object.freeze(typedKeys(STATUS_CLASSES));

export function classifyPaymentStatus(status: PaymentStatus): PaymentStatusClass {
  return STATUS_CLASSES[status];
}

// No confirm has taken effect: the backend reports `processing` while one runs and `failed` after a decline.
export function isAwaitingConfirm(status: PaymentStatus): boolean {
  return status === "requires_payment_method" || status === "requires_confirmation";
}

// `requires_payment_method` is NOT terminal: the customer can retry after a failed attempt.
export function isTerminalPaymentStatus(status: PaymentStatus): boolean {
  const statusClass = STATUS_CLASSES[status];
  return status === "failed" || statusClass === "succeeded" || statusClass === "closed";
}
