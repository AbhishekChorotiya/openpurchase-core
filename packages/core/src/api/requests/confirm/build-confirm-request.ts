// Builds the E4 confirm request body by merging the contributors' fragments.
import type { PaymentsConfirmRequestWire } from "../../wire/index.js";
import type { ConfirmRequestInput } from "./confirm-request-input.js";
import { baseContributor } from "./contributors/base.js";
import type { ConfirmContributor } from "./contributors/contributor.js";
import { customerAcceptanceContributor } from "./contributors/customer-acceptance.js";
import { mandateConsentContributor } from "./contributors/mandate-consent.js";
import { newCardContributor } from "./contributors/new-card.js";
import { savedCardContributor } from "./contributors/saved-card.js";

// Server-owned fields (amount, currency, customer, setup_future_usage, …) are never sent (ADR-006).
export const CONFIRM_CONTRIBUTORS: readonly ConfirmContributor[] = [
  baseContributor,
  newCardContributor,
  savedCardContributor,
  customerAcceptanceContributor,
  mandateConsentContributor,
];

export function buildConfirmRequest(
  input: ConfirmRequestInput,
  { locale, now }: { locale: string; now: number },
): PaymentsConfirmRequestWire {
  const context = { input, locale, now };
  const fragments = CONFIRM_CONTRIBUTORS.map((contributor) => contributor.build(context));
  // The base contributor supplies the required keys.
  const body: Record<string, unknown> = {};
  CONFIRM_CONTRIBUTORS.forEach((contributor, index) => {
    for (const [key, value] of Object.entries(fragments[index] ?? {})) {
      // A second writer would silently overwrite the first, so two contributors on one key is a bug.
      if (Object.hasOwn(body, key)) {
        throw new Error(`confirm contributor "${contributor.name}" writes duplicate key "${key}"`);
      }
      body[key] = value;
    }
  });
  return body as unknown as PaymentsConfirmRequestWire;
}
