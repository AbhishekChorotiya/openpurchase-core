// What the merchant's `collect` takes from the sheet's contacts: the email, the billing address and the shipping address,
// each only when asked for, even where the payment's form does not list the field. Never a phone. The confirm builder
// decides where they go in the body (`collectedWrites`).
import type { PlannedFieldId } from "../../../forms/form-contracts.js";
import { contactFieldOf } from "../../../forms/semantics.js";
import { markSensitive, revealSensitive, type Sensitive } from "../../../lib/brand.js";
import type { CollectOptions } from "./sheet-options.js";

const isAsked = (id: PlannedFieldId, collect: CollectOptions): boolean => {
  const key = contactFieldOf(id)?.collected?.key;
  return key !== undefined && collect[key] === true;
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
