// Builds the body of a tokenize (the v2 payment-method session confirm). It reuses the confirm builder's card and form
// contributors, so the card and the billing details are written, normalised and policed in one place (ADR-046).
import type { CardDetails } from "../../../domain/card/card-details.js";
import type { FormWrite } from "../../../forms/form-contracts.js";
import type { Sensitive } from "../../../lib/brand.js";
import type { PaymentMethodSessionConfirmRequestWire } from "../../wire/v2-payment-method-sessions.js";
import type { CardFormContext, WriteDrops } from "../confirm/contributors/contributor.js";
import { formPatchContributor } from "../confirm/contributors/form-patch.js";
import { newCardContributor } from "../confirm/contributors/new-card.js";

export interface TokenizeRequestInput {
  readonly card: Sensitive<CardDetails>;
  // Billing writes from the form engine (sensitive values); absent when nothing was collected.
  readonly form?: readonly FormWrite[];
  // The merchant's explicit acceptance to save the method. Without it no `customer_acceptance` is sent: the SDK never makes
  // consent up, and the session then stores the method as `volatile`. No `ip_address`: the browser cannot know it.
  readonly acceptance?: { readonly userAgent: string };
}

export function buildTokenizeRequest(
  { card, form, acceptance }: TokenizeRequestInput,
  { now, onDrops }: { now: number; onDrops?: ((drops: WriteDrops) => void) | undefined },
): PaymentMethodSessionConfirmRequestWire {
  const context: CardFormContext = {
    input: { method: { kind: "newCard", card }, ...(form && { form }) },
    onDrops,
  };
  const wireCard = newCardContributor.build(context)?.payment_method_data?.card;
  if (wireCard === undefined) throw new Error("tokenize request has no card");
  // Only the billing details: the form patch may name other roots (shipping, email) the session does not take.
  const billing = formPatchContributor.build(context)?.payment_method_data?.billing;
  return {
    payment_method_type: "card",
    payment_method_data: { card: wireCard, ...(billing && { billing }) },
    ...(acceptance && {
      customer_acceptance: {
        acceptance_type: "online",
        accepted_at: new Date(now).toISOString(),
        online: { user_agent: acceptance.userAgent },
      },
    }),
  };
}
