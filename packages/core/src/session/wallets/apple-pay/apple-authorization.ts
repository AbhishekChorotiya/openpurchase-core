// What the Apple Pay sheet hands back (the wallet page reduces `ApplePayPayment` to these fields) and its contacts as the
// neutral `WalletContacts`.
import type { ApplePayPaymentData } from "../../../api/requests/confirm/confirm-request-input.js";
import { markSensitive, revealSensitive, type Sensitive } from "../../../lib/brand.js";
import { bareNumber, type WalletAddress, type WalletContacts } from "../sheet/wallet-contacts.js";

// Apple's `ApplePayPaymentContact`, the fields the controller reads. Apple adds keys over time.
interface ApplePayContact {
  readonly givenName?: string;
  readonly familyName?: string;
  readonly addressLines?: readonly string[];
  readonly locality?: string;
  readonly subLocality?: string;
  readonly administrativeArea?: string;
  readonly postalCode?: string;
  readonly countryCode?: string;
  readonly emailAddress?: string;
  readonly phoneNumber?: string;
}

// SECURITY: every field is customer data or a payment token; the whole value travels as `Sensitive`.
export interface ApplePayAuthorization extends ApplePayPaymentData {
  readonly billingContact?: ApplePayContact;
  readonly shippingContact?: ApplePayContact;
}

// Apple gives the street as a list of lines and the city as `locality` (or `subLocality`); the country code is the sheet's own
// casing, and the backend wants it upper-case.
function toAddress(contact: ApplePayContact | undefined, phone: string | undefined): WalletAddress {
  const [line1, line2, ...more] = contact?.addressLines ?? [];
  const line3 = more.join(", ");
  const city = [contact?.locality, contact?.subLocality].find((name) => name);
  return {
    ...(contact?.givenName && { firstName: contact.givenName }),
    ...(contact?.familyName && { lastName: contact.familyName }),
    ...(line1 && { line1 }),
    ...(line2 && { line2 }),
    ...(line3 && { line3 }),
    ...(city && { city }),
    ...(contact?.administrativeArea && { state: contact.administrativeArea }),
    ...(contact?.postalCode && { zip: contact.postalCode }),
    ...(contact?.countryCode && { country: contact.countryCode.toUpperCase() }),
    ...(phone && { phone }),
  };
}

// SECURITY: customer data, kept `Sensitive` for the form engine. The billing contact gives the billing address; the email
// and the phone come from the shipping contact, which is where Apple's sheet puts them.
export function appleContacts(
  authorization: Sensitive<ApplePayAuthorization>,
): Sensitive<WalletContacts> {
  const { billingContact, shippingContact } = revealSensitive(authorization);
  const phone = bareNumber(shippingContact?.phoneNumber);
  return markSensitive({
    billing: toAddress(billingContact, phone),
    shipping: toAddress(shippingContact, phone),
    ...(shippingContact?.emailAddress && { email: shippingContact.emailAddress }),
  });
}

// SECURITY: the token without the contacts; it leaves the SDK in the confirm body only.
export function appleToken(authorization: Sensitive<ApplePayAuthorization>): ApplePayPaymentData {
  const { paymentData, paymentMethod, transactionIdentifier } = revealSensitive(authorization);
  return { paymentData, paymentMethod, transactionIdentifier };
}
