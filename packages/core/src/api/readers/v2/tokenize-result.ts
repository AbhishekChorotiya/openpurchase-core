// Wire-to-domain reader for the answer of a tokenize (the v2 payment-method session confirm). The only place a token and a
// card summary are read; a positive allowlist, so the holder name, ISIN, fingerprint, stored-CVC details and every unknown
// field are dropped (doc 07 §3, ADR-066).
import type { ContractReporter } from "../../tolerant.js";
import {
  parsePaymentMethodSession,
  readStorage,
  type SessionStorage,
} from "./payment-method-session.js";

export interface TokenizedCardData {
  readonly brand?: string;
  readonly last4: string;
  readonly expiryMonth: string;
  readonly expiryYear: string;
}

export type TokenizeReading =
  | {
      readonly kind: "tokenized";
      readonly token: string;
      readonly card: TokenizedCardData;
      readonly storage: SessionStorage;
    }
  // The backend asked for a step the SDK does not run (a `next_action`, or an authentication that did not succeed). The
  // payment method and its token were stored all the same.
  | { readonly kind: "next_action" };

// Returns undefined (and reports) when the response is unusable. Success needs the card summary and a token; a missing
// `authentication_details` is not success by itself.
export function readTokenizeResult(
  body: unknown,
  report: ContractReporter,
): TokenizeReading | undefined {
  const response = parsePaymentMethodSession(body, "confirmPaymentMethodSession", report);
  if (response === undefined) return undefined;
  const status = response.authentication_details?.status;
  if (
    (response.next_action !== undefined && response.next_action !== null) ||
    (status !== undefined && status !== "succeeded")
  ) {
    return { kind: "next_action" };
  }
  const card = response.payment_method_data?.card;
  // The confirm replaces the session's list, so the response holds the one token this call made.
  const token = response.associated_payment_methods?.at(-1)?.payment_method_token.data;
  if (
    card?.last4_digits == null ||
    card.expiry_month == null ||
    card.expiry_year == null ||
    token === undefined ||
    token === ""
  ) {
    report({
      kind: "schema_mismatch",
      endpoint: "confirmPaymentMethodSession",
      path: "payment_method_data.card",
    });
    return undefined;
  }
  return {
    kind: "tokenized",
    token,
    card: {
      ...(card.card_network ? { brand: card.card_network } : {}),
      last4: card.last4_digits,
      expiryMonth: card.expiry_month,
      expiryYear: card.expiry_year,
    },
    storage: readStorage(response.storage_type, report),
  };
}
