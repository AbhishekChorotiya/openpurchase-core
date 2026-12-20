// Checks the SDK's v2 payment-method-session routes and wire types against the pinned v2 spec: the endpoints, the two
// responses it reads and the confirm request it writes.
import type { ENDPOINTS_V2 } from "@openpurchase/core/api";
import type {
  PaymentMethodSessionConfirmRequestWire,
  PaymentMethodSessionListWire,
  PaymentMethodSessionWire,
} from "@openpurchase/core/api/wire/v2-payment-method-sessions";

import type { CheckListed, CheckRequest, CheckSchema, Expect } from "../compare.js";
import type { SpecResponseV2, SpecRouteV2, SpecSchemasV2 } from "../spec.js";

// A type parameter, so the conditional distributes: one route per endpoint and API version segment.
type Route<Endpoint, Version extends string> = Endpoint extends {
  method: infer M extends string;
  path: `${infer Head}{prefix}${infer Tail}`;
}
  ? `${M} ${Head}${Version}${Tail}`
  : never;
type SdkRoute = Route<(typeof ENDPOINTS_V2)[keyof typeof ENDPOINTS_V2], "v1" | "v2">;

// Both `/v1/` and `/v2/` routes, since a deployment serves either (the spec lists both).
export type EndpointsV2Check = Expect<CheckListed<Exclude<SdkRoute, SpecRouteV2>, never>>;

// Retrieve and confirm return the same schema.
export type PaymentMethodSessionCheck = Expect<
  CheckSchema<SpecSchemasV2["PaymentMethodSessionResponse"], PaymentMethodSessionWire, never>
>;
export type PaymentMethodSessionRetrieveCheck = Expect<
  CheckSchema<
    SpecResponseV2<"/v2/payment-method-sessions/{id}", "get">,
    PaymentMethodSessionWire,
    never
  >
>;
export type PaymentMethodSessionConfirmResponseCheck = Expect<
  CheckSchema<
    SpecResponseV2<"/v2/payment-method-sessions/{id}/confirm", "post">,
    PaymentMethodSessionWire,
    never
  >
>;

export type PaymentMethodSessionListCheck = Expect<
  CheckSchema<
    SpecResponseV2<"/v2/payment-method-sessions/{id}/list-payment-methods", "get">,
    PaymentMethodSessionListWire,
    never
  >
>;

// What the SDK sends. The spec marks the mandate's `ip_address` and the card's `card_holder_name` as required although the
// backend types both as optional; `CheckRequest` asks only that every key the SDK writes is in the spec, so leaving them out
// (and leaving `customer_acceptance` out) needs no exception.
export type PaymentMethodSessionConfirmRequestCheck = Expect<
  CheckRequest<
    SpecSchemasV2["PaymentMethodSessionConfirmRequest"],
    PaymentMethodSessionConfirmRequestWire
  >
>;
