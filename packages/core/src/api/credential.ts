// Parses and validates the merchant-supplied session credential.
import { IntegrationError } from "../errors/integration-error.js";
import { decodeBase64Ascii } from "../lib/base64.js";
import { markSensitive, type Sensitive } from "../lib/brand.js";

// What a payment session (v1) runs on.
export type V1Credential =
  | {
      readonly type: "clientSecret";
      readonly paymentId: string;
      readonly clientSecret: Sensitive<string>;
    }
  | {
      readonly type: "sdkAuthorization";
      readonly paymentId: string;
      readonly token: Sensitive<string>;
      // The backend takes the payment id of an `Authorization` request from the token's own `payment_id` field and
      // rejects a token without it (E2). `paymentId` above falls back to the client secret, so this says which it was.
      readonly hasPaymentIdInToken: boolean;
    };

// What a payment-method session (v2) runs on: only an `sdkAuthorization` that names the session. The v2 client-secret form
// (`cs_` with an `X-Profile-Id` header) is not supported (ADR-065). `resource` is where the id of what the credential is for
// lives; use `credentialResourceId`.
export interface PaymentMethodSessionCredential {
  readonly type: "paymentMethodSession";
  readonly resource: { readonly kind: "paymentMethodSession"; readonly id: string };
  readonly token: Sensitive<string>;
}

export type Credential = V1Credential | PaymentMethodSessionCredential;

// The id of the payment or payment-method session the credential is for.
export function credentialResourceId(credential: Credential): string {
  return credential.type === "paymentMethodSession" ? credential.resource.id : credential.paymentId;
}

export interface CredentialInput {
  readonly clientSecret?: string | undefined;
  readonly sdkAuthorization?: string | undefined;
}

// Greedy group keeps everything before the last `_secret_`, matching backend's rsplit_once("_secret_").
const V1_CLIENT_SECRET = /^([A-Za-z0-9_-]+)_secret_[A-Za-z0-9]+$/;

const PAYMENT_ENTRY = "initPaymentSession()";
const SESSION_ENTRY = "initPaymentMethodSession()";
// A payment-method session id goes into a URL path: this is the whole set of characters it may hold (the backend's ids are
// `<cell>_pms_<…>`), so a malformed token can never select another route.
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function parseCredential(
  { clientSecret, sdkAuthorization }: CredentialInput,
  { publishableKey }: { publishableKey: string },
): V1Credential {
  if (clientSecret !== undefined && sdkAuthorization === undefined) {
    return {
      type: "clientSecret",
      paymentId: paymentIdFromClientSecret(clientSecret),
      clientSecret: markSensitive(clientSecret),
    };
  }
  if (sdkAuthorization !== undefined && clientSecret === undefined) {
    return parseSdkAuthorization(sdkAuthorization, publishableKey);
  }
  throw new IntegrationError(
    "invalid_credential",
    "initPaymentSession(): pass exactly one of `clientSecret` or `sdkAuthorization`.",
  );
}

// A token that names a payment-method session is the session's, even if it also carries a payment id: it never starts a
// payment session.
export function parsePaymentMethodSessionCredential(
  { sdkAuthorization }: { readonly sdkAuthorization: string },
  { publishableKey }: { publishableKey: string },
): PaymentMethodSessionCredential {
  const { fields } = readTokenFields(sdkAuthorization, publishableKey, SESSION_ENTRY);
  const id = fields.get("payment_method_session_id");
  if (id === undefined || !SESSION_ID.test(id)) {
    throw new IntegrationError(
      "invalid_credential",
      `${SESSION_ENTRY}: \`sdkAuthorization\` must be the one created with the payment-method session.`,
    );
  }
  return {
    type: "paymentMethodSession",
    resource: { kind: "paymentMethodSession", id },
    token: markSensitive(sdkAuthorization),
  };
}

// The decoded token's fields and client secret, once it is known to be well formed and made for this publishable key.
function readTokenFields(
  token: string,
  publishableKey: string,
  entry: string,
): { fields: Map<string, string>; clientSecret: string } {
  const decoded = decodeBase64Ascii(token);
  const fields = parseTokenFields(decoded, entry);

  const tokenPublishableKey = fields.get("publishable_key");
  const clientSecret = fields.get("client_secret");
  // `profile_id` is not used by the SDK (the backend reads it), but every valid token has it.
  if (!fields.get("profile_id") || !tokenPublishableKey || !clientSecret) {
    throw invalidSdkAuthorization(entry);
  }
  if (tokenPublishableKey !== publishableKey) {
    throw new IntegrationError(
      "credential_key_mismatch",
      `${entry}: \`sdkAuthorization\` was created for a different publishable key than the one passed to OpenPurchase().`,
    );
  }
  return { fields, clientSecret };
}

function parseSdkAuthorization(token: string, publishableKey: string): V1Credential {
  const { fields, clientSecret } = readTokenFields(token, publishableKey, PAYMENT_ENTRY);
  if (fields.has("payment_method_session_id")) {
    throw new IntegrationError(
      "invalid_credential",
      `${PAYMENT_ENTRY}: this \`sdkAuthorization\` is for a payment-method session; use initPaymentMethodSession().`,
    );
  }
  const tokenPaymentId = fields.get("payment_id");
  return {
    type: "sdkAuthorization",
    paymentId: tokenPaymentId ?? paymentIdFromClientSecret(clientSecret),
    token: markSensitive(token),
    hasPaymentIdInToken: Boolean(tokenPaymentId),
  };
}

function parseTokenFields(decoded: string | undefined, entry: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const part of decoded?.split(",") ?? []) {
    const separator = part.indexOf("=");
    if (separator === -1) throw invalidSdkAuthorization(entry);
    fields.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  return fields;
}

function paymentIdFromClientSecret(clientSecret: string): string {
  if (clientSecret.startsWith("cs_")) {
    throw new IntegrationError(
      "invalid_credential",
      "initPaymentSession(): v2 client secrets (`cs_…`) are not supported yet.",
    );
  }
  const paymentId = V1_CLIENT_SECRET.exec(clientSecret)?.[1];
  if (paymentId === undefined) {
    throw new IntegrationError(
      "invalid_credential",
      "initPaymentSession(): `clientSecret` must be the payment's `client_secret` (`<payment_id>_secret_<…>`).",
    );
  }
  return paymentId;
}

function invalidSdkAuthorization(entry: string): IntegrationError {
  return new IntegrationError(
    "invalid_credential",
    `${entry}: \`sdkAuthorization\` is not a valid SDK authorization token.`,
  );
}
