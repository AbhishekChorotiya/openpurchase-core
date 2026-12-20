// deriveSessionEvents: which typed events one snapshot change produces. Pure: no DOM, no clock, no state.
import type { PaymentStatus } from "../../domain/payment-status.js";
import type { PaymentMethodSessionSnapshot } from "../../public/payment-method-session.js";
import type { SessionSnapshot } from "./snapshot.js";

/**
 * One event derived from a snapshot change. `expire` and `paymentmethodschange` carry no detail:
 * listeners read it from the new snapshot.
 */
export type SessionEvent =
  | {
      readonly type: "statuschange";
      readonly status: PaymentStatus;
      readonly previous: PaymentStatus;
    }
  | { readonly type: "expire" }
  | { readonly type: "paymentmethodschange" };

type Lists = Pick<SessionSnapshot, "paymentMethods" | "savedPaymentMethods">;

// By value, so a refresh that returned equal lists is not a change. The list-reference fast path skips the stringify.
// SECURITY: the string is compared and dropped; it is never logged or stored (saved methods are masked anyway).
function listsChanged(previous: Lists, next: Lists): boolean {
  if (
    previous.paymentMethods === next.paymentMethods &&
    previous.savedPaymentMethods === next.savedPaymentMethods
  ) {
    return false;
  }
  const fingerprint = ({ paymentMethods, savedPaymentMethods }: Lists): string =>
    JSON.stringify([paymentMethods, savedPaymentMethods]);
  return fingerprint(previous) !== fingerprint(next);
}

/**
 * Derives the events one snapshot change produces, in the fixed order `statuschange`, `expire`,
 * `paymentmethodschange`. An identical snapshot gives none. Nothing is derived at init (there is no previous snapshot).
 * An expiry during a confirm gives `expire` and no `statuschange`, because the payment status did not change.
 * @since 0.1.0
 */
export function deriveSessionEvents(
  previous: SessionSnapshot,
  next: SessionSnapshot,
): readonly SessionEvent[] {
  const events: SessionEvent[] = [];
  if (next.payment.status !== previous.payment.status) {
    events.push({
      type: "statuschange",
      status: next.payment.status,
      previous: previous.payment.status,
    });
  }
  if (next.state === "expired" && previous.state !== "expired") events.push({ type: "expire" });
  if (listsChanged(previous, next)) events.push({ type: "paymentmethodschange" });
  return events;
}

/**
 * The events one payment-method session snapshot change produces: only `expire`, once. The snapshot holds no token and no
 * card detail, so no event can carry one.
 * @since 0.1.0
 */
export function derivePaymentMethodSessionEvents(
  previous: PaymentMethodSessionSnapshot,
  next: PaymentMethodSessionSnapshot,
): readonly Extract<SessionEvent, { readonly type: "expire" }>[] {
  return next.state === "expired" && previous.state !== "expired" ? [{ type: "expire" }] : [];
}
