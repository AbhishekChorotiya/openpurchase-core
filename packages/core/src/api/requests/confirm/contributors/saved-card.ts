// Confirm request contributor: a saved card, with its security code when the card requires one.
import { revealSensitive } from "../../../../lib/sensitive.js";
import type { ConfirmContributor } from "./contributor.js";

export const savedCardContributor: ConfirmContributor = {
  name: "savedCard",
  mergeKeys: ["payment_method_data"],
  build({ input }) {
    const { method } = input;
    if (method.kind !== "savedCard") return undefined;
    return {
      ...(method.paymentMethodType !== undefined && {
        payment_method_type: method.paymentMethodType,
      }),
      payment_token: method.paymentToken,
      ...(method.cvc !== undefined && {
        // SECURITY: the security code leaves the SDK here, in the confirm body sent to the API.
        payment_method_data: { card_token: { card_cvc: revealSensitive(method.cvc) } },
      }),
    };
  },
};
