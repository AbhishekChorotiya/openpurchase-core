// Builds the E4 confirm request body by merging the contributors' fragments.
import { isRecord } from "../../../lib/narrow.js";
import { CARD_ROW, REDIRECT_ROWS } from "../../methods/registry.js";
import type { PaymentMethodWire, PaymentsConfirmRequestWire } from "../../wire/payments.js";
import {
  type ConfirmMethodInput,
  type ConfirmRequestInput,
  rowOf,
} from "./confirm-request-input.js";
import { baseContributor } from "./contributors/base.js";
import type { ConfirmContributor, WriteDrops } from "./contributors/contributor.js";
import { customerAcceptanceContributor } from "./contributors/customer-acceptance.js";
import { mandateConsentContributor } from "./contributors/mandate-consent.js";
import { formPatchContributor } from "./contributors/form-patch.js";
import { methodBodyContributor } from "./contributors/method-body.js";
import { newCardContributor } from "./contributors/new-card.js";
import { paymentExperienceContributor } from "./contributors/payment-experience.js";
import { savedCardContributor } from "./contributors/saved-card.js";
import { walletBodyContributor } from "./contributors/wallet-body.js";

// Server-owned fields (amount, currency, customer, setup_future_usage, …) are never sent (ADR-006).
export const CONFIRM_CONTRIBUTORS: readonly ConfirmContributor[] = [
  baseContributor,
  newCardContributor,
  savedCardContributor,
  methodBodyContributor,
  formPatchContributor,
  paymentExperienceContributor,
  walletBodyContributor,
  customerAcceptanceContributor,
  mandateConsentContributor,
];

// Two plain objects merge key by key, all the way down; anything else on one path (two leaves, two arrays, an object
// against a leaf) is a second writer of the same field and throws with the path.
function mergeDeep(owner: string, path: string, first: unknown, second: unknown): unknown {
  if (!isRecord(first) || !isRecord(second)) {
    throw new Error(`confirm contributor "${owner}" writes duplicate key "${path}"`);
  }
  const merged: Record<string, unknown> = { ...first };
  for (const [key, value] of Object.entries(second)) {
    merged[key] = Object.hasOwn(merged, key)
      ? mergeDeep(owner, `${path}.${key}`, merged[key], value)
      : value;
  }
  return merged;
}

type BaseKeys = Pick<PaymentsConfirmRequestWire, "payment_method" | "browser_info">;

const PAYMENT_METHODS: ReadonlySet<string> = new Set<PaymentMethodWire>([
  CARD_ROW.category,
  ...REDIRECT_ROWS.map((row) => row.category),
]);

// Runtime check of the keys only the base contributor supplies (their inner shape comes from its typed fragment).
// The body also carries the form engine's open-ended paths, so the guard claims only these two keys.
function hasBaseKeys(body: Record<string, unknown>): body is Record<string, unknown> & BaseKeys {
  return (
    typeof body["payment_method"] === "string" &&
    PAYMENT_METHODS.has(body["payment_method"]) &&
    typeof body["browser_info"] === "object" &&
    body["browser_info"] !== null
  );
}

// The `payment_method_data` key of the selected method's own data.
function familyKey(method: ConfirmMethodInput): string {
  const row = rowOf(method);
  if (row !== undefined) return row.category;
  return method.kind === "newCard" ? CARD_ROW.category : "card_token";
}

// A request carries exactly one method: the data holds the selected family (and for a redirect method exactly its
// variant), next to the shared billing and nothing else. A body that breaks this is a builder bug, not user input.
function assertOneFamily(body: Record<string, unknown>, method: ConfirmMethodInput): void {
  const data = body["payment_method_data"];
  const row = rowOf(method);
  if (data === undefined && row === undefined) return;
  if (!isRecord(data)) throw new Error("confirm request has no payment method data");
  const family = familyKey(method);
  for (const key of Object.keys(data)) {
    if (key !== family && key !== "billing") {
      throw new Error(`confirm request payment_method_data holds "${key}" besides "${family}"`);
    }
  }
  if (row === undefined) return;
  const variants = data[family];
  if (!isRecord(variants) || Object.keys(variants).join() !== row.variant) {
    throw new Error(`confirm request "${family}" does not hold exactly "${row.variant}"`);
  }
}

export function buildConfirmRequest(
  input: ConfirmRequestInput,
  {
    locale,
    now,
    onDrops,
  }: { locale: string; now: number; onDrops?: ((drops: WriteDrops) => void) | undefined },
  // The contributor list; a test passes its own to see how a second writer is refused.
  contributors: readonly ConfirmContributor[] = CONFIRM_CONTRIBUTORS,
): PaymentsConfirmRequestWire {
  const context = { input, locale, now, onDrops };
  const fragments = contributors.map((contributor) => contributor.build(context));
  // The base contributor supplies the required keys.
  const body: Record<string, unknown> = {};
  const shared = new Set<string>();
  contributors.forEach((contributor, index) => {
    for (const [key, value] of Object.entries(fragments[index] ?? {})) {
      // A second writer would silently overwrite the first, so two contributors on one key is a bug,
      // unless both declared the key in `mergeKeys`.
      if (Object.hasOwn(body, key)) {
        if (!shared.has(key) || !contributor.mergeKeys?.includes(key)) {
          throw new Error(
            `confirm contributor "${contributor.name}" writes duplicate key "${key}"`,
          );
        }
        body[key] = mergeDeep(contributor.name, key, body[key], value);
      } else {
        body[key] = value;
        if (contributor.mergeKeys?.includes(key)) shared.add(key);
      }
    }
  });
  if (!hasBaseKeys(body)) throw new Error("confirm request is missing the base contributor's keys");
  assertOneFamily(body, input.method);
  return body;
}
