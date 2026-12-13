// Confirm request contributor: the customer's consent to save the method (doc 10 §4.3).
import type { CustomerAcceptanceWire } from "../../../wire/payments.js";
import type { ConfirmContributor, ConfirmContext } from "./contributor.js";

function shouldSendCustomerAcceptance({ input }: ConfirmContext): boolean {
  const { intent, method, saveConsent } = input;
  // Mandate terms are shown as consent, so a saved card on a setup payment still sends it.
  if (
    intent.paymentType === "setup_mandate" ||
    intent.paymentType === "new_mandate" ||
    intent.hasMandatePayment
  ) {
    return true;
  }
  if (method.kind === "savedCard") return false;
  if (intent.isGuest) return false;
  return saveConsent.isChecked && saveConsent.saveSupport !== "no";
}

// SECURITY: no ip_address; the backend fills it from the connection and the type denies unknown fields.
export function readCustomerAcceptance(
  context: ConfirmContext,
): CustomerAcceptanceWire | undefined {
  if (!shouldSendCustomerAcceptance(context)) return undefined;
  return {
    acceptance_type: "online",
    accepted_at: new Date(context.now).toISOString(),
    online: { user_agent: context.input.browserInfo.userAgent },
  };
}

export const customerAcceptanceContributor: ConfirmContributor = {
  name: "customerAcceptance",
  build(context) {
    const acceptance = readCustomerAcceptance(context);
    return acceptance && { customer_acceptance: acceptance };
  },
};
