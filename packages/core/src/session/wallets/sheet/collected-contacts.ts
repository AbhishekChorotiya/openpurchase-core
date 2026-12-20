// What the merchant's `collect` takes from the sheet's contacts: the email, the billing address and the shipping address,
// each only when asked for, even where the payment's form does not list the field. Never a phone. The confirm builder
// decides where they go in the body (`collectedWrites`).
import type { PlannedFieldId } from "../../../forms/types.js";
import { markSensitive, revealSensitive, type Sensitive } from "../../../lib/brand.js";
import type { CollectOptions } from "./sheet-options.js";

const isAsked = (id: PlannedFieldId, collect: CollectOptions): boolean => {
  if (id === "email") return collect.email === true;
  if (id.startsWith("billing.address.")) return collect.billingAddress === true;
  if (id.startsWith("shipping.address.")) return collect.shippingAddress === true;
  return false;
};

// `values` are the sheet's contacts by field id (`contactFormValues`).
export function collectedContacts(
  values: Sensitive<Readonly<Record<PlannedFieldId, string>>>,
  collect: CollectOptions,
): Sensitive<Readonly<Record<PlannedFieldId, string>>> {
  // SECURITY: revealed only to filter the fields; they are marked again at once.
  return markSensitive(
    Object.fromEntries(
      Object.entries(revealSensitive(values)).filter(([id]) => isAsked(id, collect)),
    ),
  );
}
