// Confirm request contributor: the customer's consent to save the method (doc 10 §4.3).
import { acceptanceToSend, consentFor, hasMandateIntent } from "../../../../domain/consent.js";
import type { CustomerAcceptanceWire } from "../../../wire/payments.js";
import type { ConfirmContributor, ConfirmContext } from "./contributor.js";

function shouldSendCustomerAcceptance({ input }: ConfirmContext): boolean {
  const consent = consentFor({
    // Mandate terms are shown as consent, so a saved card on a setup payment still sends it.
    hasMandate: hasMandateIntent(input.intent),
    isGuest: input.intent.isGuest,
    saveSupport: input.saveConsent.saveSupport,
    // A wallet is a non-card method: it never saves and never accepts a mandate here.
    method: input.method.kind === "wallet" ? "method" : input.method.kind,
  });
  return acceptanceToSend(consent, { isChecked: input.saveConsent.isChecked });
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
