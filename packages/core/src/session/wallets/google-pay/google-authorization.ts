// What the Google Pay sheet hands back (the host reduces Google's `PaymentData` to these fields) and its contacts as the
// neutral `WalletContacts`.
import type { GooglePayPaymentData } from "../../../api/requests/confirm/confirm-request-input.js";
import { markSensitive, revealSensitive, type Sensitive } from "../../../lib/brand.js";
import { bareNumber, type WalletAddress, type WalletContacts } from "../sheet/wallet-contacts.js";

interface GooglePayAddress {
  readonly name?: string;
  readonly address1?: string;
  readonly address2?: string;
  readonly address3?: string;
  readonly locality?: string;
  readonly administrativeArea?: string;
  readonly postalCode?: string;
  readonly countryCode?: string;
  readonly phoneNumber?: string;
}

// SECURITY: every field is customer data or a payment token; the whole value travels as `Sensitive`.
export interface GooglePayAuthorization {
  readonly paymentMethodData: GooglePayPaymentData & {
    readonly info: { readonly billingAddress?: GooglePayAddress };
  };
  readonly email?: string;
  readonly shippingAddress?: GooglePayAddress;
}

// Google gives one name string; the backend wants both parts.
function splitName(name: string | undefined): { firstName?: string; lastName?: string } {
  const [first, ...rest] = (name ?? "").trim().split(/\s+/);
  const last = rest.join(" ");
  return { ...(first && { firstName: first }), ...(last && { lastName: last }) };
}

const toAddress = (address: GooglePayAddress | undefined): WalletAddress | undefined => {
  if (address === undefined) return undefined;
  const phone = bareNumber(address.phoneNumber);
  return {
    ...splitName(address.name),
    ...(address.address1 && { line1: address.address1 }),
    ...(address.address2 && { line2: address.address2 }),
    ...(address.address3 && { line3: address.address3 }),
    ...(address.locality && { city: address.locality }),
    ...(address.administrativeArea && { state: address.administrativeArea }),
    ...(address.postalCode && { zip: address.postalCode }),
    ...(address.countryCode && { country: address.countryCode }),
    ...(phone && { phone }),
  };
};

// SECURITY: customer data, kept `Sensitive` for the form engine.
export function googleContacts(
  authorization: Sensitive<GooglePayAuthorization>,
): Sensitive<WalletContacts> {
  const revealed = revealSensitive(authorization);
  const { billingAddress } = revealed.paymentMethodData.info;
  const billing = toAddress(billingAddress);
  const shipping = toAddress(revealed.shippingAddress);
  return markSensitive({
    ...(billing && { billing }),
    ...(shipping && { shipping }),
    ...(revealed.email && { email: revealed.email }),
  });
}

// SECURITY: the token without the contacts (`info.billingAddress` is one); it leaves the SDK in the confirm body only.
export function googleToken(
  authorization: Sensitive<GooglePayAuthorization>,
): GooglePayPaymentData {
  const { type, description, info, tokenizationData } =
    revealSensitive(authorization).paymentMethodData;
  const { cardNetwork, cardDetails, assuranceDetails, cardFundingSource } = info;
  return {
    type,
    description,
    info: {
      cardNetwork,
      cardDetails,
      ...(assuranceDetails && { assuranceDetails }),
      ...(cardFundingSource && { cardFundingSource }),
    },
    tokenizationData,
  };
}
