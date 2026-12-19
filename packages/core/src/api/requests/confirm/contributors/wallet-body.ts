// Confirm request contributor: a wallet's token (the one writer of `payment_method_data.wallet`) and the connector it
// was created for (the one writer of `connector`). Contacts reach the body as form values, through formPatch.
import { encodeBase64Utf8 } from "../../../../lib/base64.js";
import { revealSensitive } from "../../../../lib/sensitive.js";
import type { WalletTokenWire } from "../../../wire/payments.js";
import type {
  ApplePayPaymentData,
  GooglePayPaymentData,
  PaypalPaymentData,
} from "../confirm-request-input.js";
import type { ConfirmContributor } from "./contributor.js";

interface TokenData {
  google_pay: GooglePayPaymentData;
  apple_pay: ApplePayPaymentData;
  paypal: PaypalPaymentData;
}

const googleWire = ({
  type,
  description,
  info,
  tokenizationData,
}: GooglePayPaymentData): WalletTokenWire => {
  const { assuranceDetails, cardFundingSource } = info;
  return {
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
  };
};

// The backend decodes `payment_data` from base64 to the token's JSON text, so the text is encoded as it was received.
const appleWire = ({
  paymentData,
  paymentMethod,
  transactionIdentifier,
}: ApplePayPaymentData): WalletTokenWire => ({
  apple_pay: {
    payment_data: encodeBase64Utf8(paymentData),
    payment_method: {
      display_name: paymentMethod.displayName,
      network: paymentMethod.network,
      type: paymentMethod.type,
    },
    transaction_identifier: transactionIdentifier,
  },
});

const paypalWire = ({ orderId }: PaypalPaymentData): WalletTokenWire => ({
  paypal_sdk: { token: orderId },
});

// How each wallet's token is written: the one place a wallet's wire shape lives.
const TOKEN_WIRE: { readonly [W in keyof TokenData]: (data: TokenData[W]) => WalletTokenWire } = {
  google_pay: googleWire,
  apple_pay: appleWire,
  paypal: paypalWire,
};

const toWire = <W extends keyof TokenData>(wallet: W, data: TokenData[W]): WalletTokenWire =>
  TOKEN_WIRE[wallet](data);

export const walletBodyContributor: ConfirmContributor = {
  name: "walletBody",
  mergeKeys: ["payment_method_data"],
  build({ input }) {
    const { method } = input;
    if (method.kind !== "wallet") return undefined;
    // SECURITY: the wallet token leaves the SDK here, in the confirm body sent to the API.
    const { wallet, data } = revealSensitive(method.payment);
    return {
      connector: [method.connector],
      payment_method_data: { wallet: toWire(wallet, data) },
    };
  },
};
