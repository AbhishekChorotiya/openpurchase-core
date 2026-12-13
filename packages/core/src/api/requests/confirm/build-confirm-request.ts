// Builds the E4 confirm request body by merging the contributors' fragments.
import type { PaymentsConfirmRequestWire } from "../../wire/payments.js";
import type { ConfirmRequestInput } from "./confirm-request-input.js";
import { baseContributor } from "./contributors/base.js";
import type { ConfirmContributor } from "./contributors/contributor.js";
import { customerAcceptanceContributor } from "./contributors/customer-acceptance.js";
import { mandateConsentContributor } from "./contributors/mandate-consent.js";
import { formPatchContributor } from "./contributors/form-patch.js";
import { newCardContributor } from "./contributors/new-card.js";
import { savedCardContributor } from "./contributors/saved-card.js";

// Server-owned fields (amount, currency, customer, setup_future_usage, …) are never sent (ADR-006).
export const CONFIRM_CONTRIBUTORS: readonly ConfirmContributor[] = [
  baseContributor,
  newCardContributor,
  savedCardContributor,
  formPatchContributor,
  customerAcceptanceContributor,
  mandateConsentContributor,
];

function mergeOneLevel(owner: string, key: string, first: unknown, second: unknown): unknown {
  const merged: Record<string, unknown> = { ...(first as Record<string, unknown>) };
  for (const [subKey, value] of Object.entries(second as Record<string, unknown>)) {
    if (Object.hasOwn(merged, subKey)) {
      throw new Error(`confirm contributor "${owner}" writes duplicate key "${key}.${subKey}"`);
    }
    merged[subKey] = value;
  }
  return merged;
}

export function buildConfirmRequest(
  input: ConfirmRequestInput,
  { locale, now }: { locale: string; now: number },
): PaymentsConfirmRequestWire {
  const context = { input, locale, now };
  const fragments = CONFIRM_CONTRIBUTORS.map((contributor) => contributor.build(context));
  // The base contributor supplies the required keys.
  const body: Record<string, unknown> = {};
  const shared = new Set<string>();
  CONFIRM_CONTRIBUTORS.forEach((contributor, index) => {
    for (const [key, value] of Object.entries(fragments[index] ?? {})) {
      // A second writer would silently overwrite the first, so two contributors on one key is a bug,
      // unless both declared the key in `mergeKeys`.
      if (Object.hasOwn(body, key)) {
        if (!shared.has(key) || !contributor.mergeKeys?.includes(key)) {
          throw new Error(
            `confirm contributor "${contributor.name}" writes duplicate key "${key}"`,
          );
        }
        body[key] = mergeOneLevel(contributor.name, key, body[key], value);
      } else {
        body[key] = value;
        if (contributor.mergeKeys?.includes(key)) shared.add(key);
      }
    }
  });
  return body as unknown as PaymentsConfirmRequestWire;
}
