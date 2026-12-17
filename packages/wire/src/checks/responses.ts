// Checks the SDK's wire response types against the pinned backend spec, one check per type.
import type {
  ClientPaymentMethodsListNotInSpec,
  ClientPaymentMethodsListWire,
} from "@openpurchase/core/api/wire/client-payment-methods-list";
import type {
  ErrorResponseNotInSpec,
  ErrorResponseWire,
} from "@openpurchase/core/api/wire/error-response";
import type {
  PaymentsResponseNotInSpec,
  PaymentsResponseWire,
} from "@openpurchase/core/api/wire/payments";
import type {
  ApplePaySessionTokenWire,
  GooglePaySessionTokenWire,
  GooglePayThirdPartyTokenWire,
  PaymentsPostSessionTokensResponseNotInSpec,
  PaymentsPostSessionTokensResponseWire,
  PaymentsSessionResponseWire,
  PaypalSessionTokenWire,
} from "@openpurchase/core/api/wire/session-tokens";

import type { CheckSchema, Expect } from "../compare.js";
import type { SpecResponse, SpecSchemas } from "../spec.js";

export type ClientPaymentMethodsListCheck = Expect<
  CheckSchema<
    SpecResponse<"/payments/{payment_id}/client", "get">,
    ClientPaymentMethodsListWire,
    ClientPaymentMethodsListNotInSpec
  >
>;

// Checked against E5's PaymentsResponse: the backend returns it for confirm too, and E4's type is a documentation subset of it.
export type PaymentsResponseCheck = Expect<
  CheckSchema<
    SpecResponse<"/payments/{payment_id}", "get">,
    PaymentsResponseWire,
    PaymentsResponseNotInSpec
  >
>;

export type ErrorResponseCheck = Expect<
  CheckSchema<
    { error: SpecSchemas["GenericErrorResponseOpenApi"] },
    ErrorResponseWire,
    ErrorResponseNotInSpec
  >
>;

export type PaymentsSessionResponseCheck = Expect<
  CheckSchema<SpecResponse<"/payments/session_tokens", "post">, PaymentsSessionResponseWire, never>
>;

// The entries are checked against the spec's per-wallet schemas: the SDK reads them by `wallet_name`, which the spec adds as a tag.
export type ApplePaySessionTokenCheck = Expect<
  CheckSchema<SpecSchemas["ApplepaySessionTokenResponse"], ApplePaySessionTokenWire, never>
>;

export type GooglePaySessionTokenCheck = Expect<
  CheckSchema<SpecSchemas["GooglePaySessionResponse"], GooglePaySessionTokenWire, never>
>;

export type GooglePayThirdPartyTokenCheck = Expect<
  CheckSchema<SpecSchemas["GooglePayThirdPartySdk"], GooglePayThirdPartyTokenWire, never>
>;

export type PaypalSessionTokenCheck = Expect<
  CheckSchema<SpecSchemas["PaypalSessionTokenResponse"], PaypalSessionTokenWire, never>
>;

export type PaymentsPostSessionTokensResponseCheck = Expect<
  CheckSchema<
    SpecResponse<"/payments/{payment_id}/post_session_tokens", "post">,
    PaymentsPostSessionTokensResponseWire,
    PaymentsPostSessionTokensResponseNotInSpec
  >
>;
