// Where the sheet's contacts go in the confirm body when the merchant's `collect` asked for them (m3 decision 3,
// backend-verified): the email to root `email`, the billing address to `payment_method_data.billing`, the shipping
// address to root `shipping`, even where the payment's form does not list the field. Never a phone (its format is
// unverified), a shipping email or a customer id. The writes go through formPatch, the one writer of these targets (ADR-046).
import { SealedValue } from "../../../forms/sealed.js";
import type { FieldKind, FormWrite, PlannedFieldId } from "../../../forms/types.js";
import { revealSensitive, type Sensitive } from "../../../lib/brand.js";

function targetOf(id: PlannedFieldId): readonly string[] | undefined {
  if (id === "email") return ["email"];
  if (id.startsWith("billing.address.")) return ["payment_method_data", ...id.split(".")];
  if (id.startsWith("shipping.address.")) return id.split(".");
  return undefined;
}

// The kinds of the contacts the sheet can hand over: only a country is normalised differently from plain text.
function kindOf(id: PlannedFieldId): FieldKind {
  if (id === "email") return "email";
  return id.endsWith(".address.country") ? "country" : "text";
}

// `collected` are the contacts the merchant asked for, by form field id; `written` are the form engine's writes, whose
// targets are left to the form.
export function collectedWrites(
  collected: Sensitive<Readonly<Record<PlannedFieldId, string>>> | undefined,
  written: readonly FormWrite[],
): readonly FormWrite[] {
  if (collected === undefined) return [];
  const taken = new Set(written.map(({ path }) => path.join(".")));
  const writes: FormWrite[] = [];
  // SECURITY: revealed only to be sealed again at once, in a write for the confirm body.
  for (const [id, value] of Object.entries(revealSensitive(collected))) {
    const path = targetOf(id);
    if (path !== undefined && !taken.has(path.join("."))) {
      writes.push({ path, kind: kindOf(id), value: new SealedValue(value) });
    }
  }
  return writes;
}
