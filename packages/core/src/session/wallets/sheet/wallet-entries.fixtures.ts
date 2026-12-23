// Wallet test data: the recorded E3 entries, E9's order reply and a payment update that matches the recorded sheet's total.
import sample from "../../../api/readers/session-tokens/session-tokens.fixtures.json" with { type: "json" };
import type { PaymentUpdate } from "../../../api/readers/payment.js";
import type { ApplePaySessionTokenEntry } from "../../../api/readers/session-tokens/apple-pay.js";
import type { GooglePaySessionTokenEntry } from "../../../api/readers/session-tokens/google-pay.js";
import type { PaypalSessionTokenEntry } from "../../../api/readers/session-tokens/paypal.js";
import type { PostSessionTokens } from "../../../api/readers/session-tokens/post-session-tokens.js";
import {
  readSessionTokens,
  type SessionTokens,
} from "../../../api/readers/session-tokens/read-session-tokens.js";
import { ok, type Result } from "../../../lib/result.js";

export const googleEntryBody = sample.session_token.find(
  ({ wallet_name: name }) => name === "google_pay",
);

export function tokensOf(...entries: readonly unknown[]): SessionTokens {
  const tokens = readSessionTokens(
    { payment_id: "pay_1", session_token: entries },
    () => undefined,
  );
  if (tokens === undefined) throw new Error("the fake tokens must parse");
  return tokens;
}

export const appleEntryBody = sample.session_token.find(
  ({ wallet_name: name }) => name === "apple_pay",
);

export function appleEntry(over: object = {}): ApplePaySessionTokenEntry {
  const [entry] = tokensOf({ ...appleEntryBody, ...over }).entries;
  if (entry?.wallet !== "apple_pay") throw new Error("the fake entry must be Apple Pay");
  return entry;
}

export const paypalEntryBody = sample.session_token.find(
  ({ wallet_name: name }) => name === "paypal",
);

export function paypalEntry(over: object = {}): PaypalSessionTokenEntry {
  const [entry] = tokensOf({ ...paypalEntryBody, ...over }).entries;
  if (entry?.wallet !== "paypal") throw new Error("the fake entry must be PayPal");
  return entry;
}

// E9's answer for a PayPal order: the order id and the action that tells the page to confirm.
export const ORDER_REPLY: PostSessionTokens = {
  status: "requires_confirmation",
  orderId: "ORDER_1",
};

export const postedOrder = (
  over: Partial<PostSessionTokens> = {},
): Result<PostSessionTokens, never> => ok({ ...ORDER_REPLY, ...over });

export function googleEntry(over: object = {}): GooglePaySessionTokenEntry {
  const [entry] = tokensOf({ ...googleEntryBody, ...over }).entries;
  if (entry?.wallet !== "google_pay") throw new Error("the fake entry must be Google Pay");
  return entry;
}

// The recorded sheet is 65.40 USD, so the intent amount is 6540.
export const INTENT_AMOUNT = 6540;

export function paymentUpdate(over: Partial<PaymentUpdate> = {}): PaymentUpdate {
  return {
    status: "requires_confirmation",
    amount: INTENT_AMOUNT,
    currency: "USD",
    netAmount: INTENT_AMOUNT,
    ...over,
  };
}
