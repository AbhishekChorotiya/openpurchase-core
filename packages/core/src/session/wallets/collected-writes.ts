// What the merchant's `collect` option puts into the confirm body (m3 decision 3, backend-verified): the sheet's email
// to root `email`, its billing address to `payment_method_data.billing`, its shipping address to root `shipping`, each
// only when the merchant asked for it, even where the payment's form does not list the field. Never a phone (its
// format is unverified) and never a customer id. A target the form already writes is left to the form.
import { SealedValue } from "../../forms/sealed.js";
import type { PlannedFieldId, FormWrite } from "../../forms/types.js";
import { revealSensitive, type Sensitive } from "../../lib/sensitive.js";
import type { CollectOptions } from "./google-request.js";

function targetOf(id: PlannedFieldId, collect: CollectOptions): readonly string[] | undefined {
  if (id === "email") return collect.email === true ? ["email"] : undefined;
  if (id.startsWith("billing.address.")) {
    return collect.billingAddress === true ? ["payment_method_data", ...id.split(".")] : undefined;
  }
  if (id.startsWith("shipping.address.")) {
    return collect.shippingAddress === true ? id.split(".") : undefined;
  }
  return undefined;
}

// `values` are the sheet's contacts by field id (`contactValues`); `written` are the form engine's writes.
export function collectedWrites(
  values: Sensitive<Readonly<Record<PlannedFieldId, string>>>,
  collect: CollectOptions,
  written: readonly FormWrite[],
): readonly FormWrite[] {
  const taken = new Set(written.map(({ path }) => path.join(".")));
  const writes: FormWrite[] = [];
  // SECURITY: revealed only to be sealed again at once, in a write for the confirm body.
  for (const [id, value] of Object.entries(revealSensitive(values))) {
    const path = targetOf(id, collect);
    if (path !== undefined && !taken.has(path.join("."))) {
      writes.push({ path, value: new SealedValue(value) });
    }
  }
  return writes;
}
