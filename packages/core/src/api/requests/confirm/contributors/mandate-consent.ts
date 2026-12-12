// Confirm request contributor: attaches consent to mandate terms the merchant server already set (doc 10 §4.4).
import { readCustomerAcceptance } from "./customer-acceptance.js";
import type { ConfirmContributor } from "./contributor.js";

export const mandateConsentContributor: ConfirmContributor = {
  name: "mandateConsent",
  build(context) {
    if (!context.input.intent.hasMandatePayment) return undefined;
    const acceptance = readCustomerAcceptance(context);
    // mandate_type and update_mandate_id are never sent; the server's stored mandate_type wins.
    return acceptance && { mandate_data: { customer_acceptance: acceptance } };
  },
};
