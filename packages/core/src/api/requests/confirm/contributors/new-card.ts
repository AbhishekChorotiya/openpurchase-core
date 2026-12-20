// Confirm request contributor: the card the customer typed.
import { revealSensitive } from "../../../../lib/brand.js";
import type { CardFormContext, ConfirmContributor } from "./contributor.js";

export const newCardContributor: ConfirmContributor<CardFormContext> = {
  name: "newCard",
  mergeKeys: ["payment_method_data"],
  build({ input }) {
    if (input.method.kind !== "newCard") return undefined;
    // SECURITY: card data leaves the SDK here, in the confirm body sent to the API.
    const { number, expiryMonth, expiryYear, cvc, holderName } = revealSensitive(input.method.card);
    return {
      // No `payment_method_type`: the backend derives credit or debit from the card.
      payment_method_data: {
        card: {
          card_number: number,
          card_exp_month: expiryMonth,
          card_exp_year: expiryYear,
          card_cvc: cvc,
          ...(holderName && { card_holder_name: holderName }),
        },
      },
    };
  },
};
