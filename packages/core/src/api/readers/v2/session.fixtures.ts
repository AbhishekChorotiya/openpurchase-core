// Test data for the v2 payment-method session: bodies built from the pinned v2 spec (tag 2026.12.04.0) and the backend code,
// NOT recorded from a deployment (doc 22: no v2 recording exists). Placeholder values only.
import { encodeBase64Utf8 } from "../../../lib/base64.js";
import type { ContractIssue } from "../../tolerant.js";

export const PUBLISHABLE_KEY = "pk_snd_123";
export const SESSION_ID = "12345_pms_01abc";

// Values the SDK must never hand to the page: each appears in a body below.
export const SENSITIVE = {
  holderName: "Jane Holder",
  isin: "411111",
  fingerprint: "fp_secret_marker",
  savedToken: "token_saved_marker",
  clientSecret: "CLIENT_SECRET_REDACTED",
  cvcStorage: "cvc_storage_marker",
};

// A `base64(key=value,…)` token as the backend encodes it.
export function sdkAuthorization(fields: Readonly<Record<string, string>>): string {
  return encodeBase64Utf8(
    Object.entries(fields)
      .map(([key, value]) => `${key}=${value}`)
      .join(","),
  );
}

const BASE_TOKEN_FIELDS = {
  profile_id: "pro_1",
  publishable_key: PUBLISHABLE_KEY,
  client_secret: "cs_v2_marker",
};

export const SESSION_TOKEN = sdkAuthorization({
  ...BASE_TOKEN_FIELDS,
  payment_method_session_id: SESSION_ID,
});

export const tokenWith = (extra: Record<string, string>): string =>
  sdkAuthorization({ ...BASE_TOKEN_FIELDS, ...extra });

// `PaymentMethodSessionResponse` of a retrieve.
export function sessionBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: SESSION_ID,
    expires_at: "2026-12-20T10:15:00.000Z",
    client_secret: SENSITIVE.clientSecret,
    storage_type: "persistent",
    keep_alive: false,
    associated_payment_methods: [
      { payment_method_token: { type: "single_use", data: "token_old" } },
    ],
    ...overrides,
  };
}

// `PaymentMethodSessionResponse` of a confirm: one new token and the card's summary.
export function tokenizedBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return sessionBody({
    associated_payment_methods: [
      { payment_method_token: { type: "single_use", data: "token_new" } },
    ],
    payment_method_data: {
      card: {
        last4_digits: "4242",
        expiry_month: "12",
        expiry_year: "2030",
        card_network: "Visa",
        card_holder_name: SENSITIVE.holderName,
        card_isin: SENSITIVE.isin,
        card_fingerprint: SENSITIVE.fingerprint,
      },
    },
    card_cvc_token_storage: { token: SENSITIVE.cvcStorage },
    ...overrides,
  });
}

// `PaymentMethodListResponseForSession`: two connectors give two `card`/`credit` entries.
export function listBody(): Record<string, unknown> {
  const requiredFields = (paths: readonly string[]): unknown[] =>
    paths.map((path) => ({
      required_field: path,
      display_name: path.split(".").at(-1),
      field_type: path.endsWith("country") ? { user_country: { options: ["US", "DE"] } } : "text",
      value: null,
    }));
  return {
    payment_methods_enabled: [
      {
        payment_method_type: "card",
        payment_method_subtype: "credit",
        customer_acceptance_support: "supported",
        required_fields: requiredFields([
          "payment_method_data.billing.address.country",
          "payment_method_data.billing.address.first_name",
        ]),
      },
      {
        payment_method_type: "card",
        payment_method_subtype: "credit",
        customer_acceptance_support: "supported",
        required_fields: requiredFields(["payment_method_data.billing.address.country"]),
      },
    ],
    customer_payment_methods: [
      { payment_method_token: SENSITIVE.savedToken, card: { last4_digits: "1111" } },
    ],
  };
}

export function collect(): { issues: ContractIssue[]; report: (issue: ContractIssue) => void } {
  const issues: ContractIssue[] = [];
  return { issues, report: (issue) => issues.push(issue) };
}
