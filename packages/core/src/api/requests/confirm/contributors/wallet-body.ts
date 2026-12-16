// Confirm request contributor: a wallet's token (the one writer of `payment_method_data.wallet`) and the connector it
// was created for (the one writer of `connector`). Contacts reach the body as form values, through formPatch.
import { revealSensitive } from "../../../../lib/sensitive.js";
import type { ConfirmContributor } from "./contributor.js";

export const walletBodyContributor: ConfirmContributor = {
  name: "walletBody",
  mergeKeys: ["payment_method_data"],
  build({ input }) {
    const { method } = input;
    if (method.kind !== "wallet") return undefined;
    // SECURITY: the wallet token leaves the SDK here, in the confirm body sent to the API.
    const { type, description, info, tokenizationData } = revealSensitive(method.payment);
    const { assuranceDetails, cardFundingSource } = info;
    return {
      connector: [method.connector],
      payment_method_data: {
        wallet: {
          google_pay: {
            type,
            description,
            info: {
              card_network: info.cardNetwork,
              card_details: info.cardDetails,
              ...(assuranceDetails && {
                assurance_details: {
                  card_holder_authenticated: assuranceDetails.cardHolderAuthenticated,
                  account_verified: assuranceDetails.accountVerified,
                },
              }),
              ...(cardFundingSource && { card_funding_source: cardFundingSource }),
            },
            tokenization_data: { type: tokenizationData.type, token: tokenizationData.token },
          },
        },
      },
    };
  },
};
