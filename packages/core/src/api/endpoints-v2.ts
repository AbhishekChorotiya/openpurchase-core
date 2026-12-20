// Declares the backend endpoints of the v2 API the SDK calls, by id (see `endpoints.ts` for v1).
import type { EndpointSpec } from "./endpoints.js";

// The v2 API is client-authenticated by header, so no endpoint adds `client_secret` to the query or body. `{prefix}` is the
// API version segment of the deployment (`v2`, or `v1` on a backend that serves the same routes there); the wire check asks
// the spec for both.
export const ENDPOINTS_V2: {
  readonly retrievePaymentMethodSession: EndpointSpec<
    "get",
    "/{prefix}/payment-method-sessions/{id}"
  >;
  readonly listPaymentMethodSessionMethods: EndpointSpec<
    "get",
    "/{prefix}/payment-method-sessions/{id}/list-payment-methods"
  >;
  readonly confirmPaymentMethodSession: EndpointSpec<
    "post",
    "/{prefix}/payment-method-sessions/{id}/confirm"
  >;
} = {
  retrievePaymentMethodSession: {
    method: "get",
    path: "/{prefix}/payment-method-sessions/{id}",
    timeoutMs: 15_000,
    isIdempotent: true,
    hasClientSecret: false,
  },
  listPaymentMethodSessionMethods: {
    method: "get",
    path: "/{prefix}/payment-method-sessions/{id}/list-payment-methods",
    timeoutMs: 10_000,
    isIdempotent: true,
    hasClientSecret: false,
  },
  // Never retried: two confirms store two payment methods (the backend has no guard).
  confirmPaymentMethodSession: {
    method: "post",
    path: "/{prefix}/payment-method-sessions/{id}/confirm",
    timeoutMs: 30_000,
    isIdempotent: false,
    hasClientSecret: false,
  },
};
