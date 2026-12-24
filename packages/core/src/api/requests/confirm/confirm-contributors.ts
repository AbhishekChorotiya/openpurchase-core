// The contributors of the E4 confirm body, one per body rule. Server-owned fields (amount, currency, customer,
// setup_future_usage, …) are never sent (ADR-006).
import { baseContributor } from "./contributors/base.js";
import type { ConfirmContributor } from "./contributors/contributor.js";
import { customerAcceptanceContributor } from "./contributors/customer-acceptance.js";
import { mandateConsentContributor } from "./contributors/mandate-consent.js";
import { formPatchContributor } from "./contributors/form-patch.js";
import { methodBodyContributor } from "./contributors/method-body.js";
import { newCardContributor } from "./contributors/new-card.js";
import { paymentExperienceContributor } from "./contributors/payment-experience.js";
import { savedCardContributor } from "./contributors/saved-card.js";
import { walletBodyContributor } from "./contributors/wallet-body.js";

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
