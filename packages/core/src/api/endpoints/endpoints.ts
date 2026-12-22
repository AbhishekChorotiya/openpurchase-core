// Declares every backend endpoint the SDK calls, by id.
export interface EndpointSpec<
  Method extends "get" | "post" = "get" | "post",
  Path extends string = string,
> {
  readonly method: Method;
  readonly path: Path;
  readonly timeoutMs: number;
  // Safe to send again after a network failure or 5xx. Only GETs are.
  readonly isIdempotent: boolean;
  // Whether the API client adds `client_secret` (query on GET, body on POST). The poll endpoint is keyed by `poll_id` alone.
  readonly hasClientSecret: boolean;
}

export const ENDPOINTS: {
  readonly paymentMethodList: EndpointSpec<"get", "/payments/{payment_id}/client">;
  readonly confirmPayment: EndpointSpec<"post", "/payments/{payment_id}/confirm">;
  readonly retrievePayment: EndpointSpec<"get", "/payments/{payment_id}">;
  readonly threeDsAuthentication: EndpointSpec<"post", "/payments/{payment_id}/3ds/authentication">;
  readonly completeAuthorize: EndpointSpec<"post", "/payments/{payment_id}/complete_authorize">;
  readonly pollStatus: EndpointSpec<"get", "/poll/status/{poll_id}">;
  readonly sdkConfig: EndpointSpec<"get", "/v1/sdk/configs/{platform}/sdk_config.json">;
  readonly sessionTokens: EndpointSpec<"post", "/payments/session_tokens">;
  readonly postSessionTokens: EndpointSpec<"post", "/payments/{payment_id}/post_session_tokens">;
} = {
  // E1
  paymentMethodList: {
    method: "get",
    path: "/payments/{payment_id}/client",
    timeoutMs: 10_000,
    isIdempotent: true,
    hasClientSecret: true,
  },
  // E4
  confirmPayment: {
    method: "post",
    path: "/payments/{payment_id}/confirm",
    timeoutMs: 30_000,
    isIdempotent: false,
    hasClientSecret: true,
  },
  // E5
  retrievePayment: {
    method: "get",
    path: "/payments/{payment_id}",
    timeoutMs: 15_000,
    isIdempotent: true,
    hasClientSecret: true,
  },
  // E6: never retried; a lost response is reconciled with E5.
  threeDsAuthentication: {
    method: "post",
    path: "/payments/{payment_id}/3ds/authentication",
    timeoutMs: 30_000,
    isIdempotent: false,
    hasClientSecret: true,
  },
  // E7: never retried, like E6.
  completeAuthorize: {
    method: "post",
    path: "/payments/{payment_id}/complete_authorize",
    timeoutMs: 30_000,
    isIdempotent: false,
    hasClientSecret: true,
  },
  // E8
  pollStatus: {
    method: "get",
    path: "/poll/status/{poll_id}",
    timeoutMs: 15_000,
    isIdempotent: true,
    hasClientSecret: false,
  },
  // E2: the SDK config. The platform segment is ignored by the backend; the credential decides access.
  sdkConfig: {
    method: "get",
    path: "/v1/sdk/configs/{platform}/sdk_config.json",
    timeoutMs: 10_000,
    isIdempotent: true,
    hasClientSecret: true,
  },
  // E3: never retried. Every Apple Pay entry makes the backend call Apple, so a repeat costs; the caller decides when to ask again.
  sessionTokens: {
    method: "post",
    path: "/payments/session_tokens",
    timeoutMs: 20_000,
    isIdempotent: false,
    hasClientSecret: true,
  },
  // E9: never retried; it creates the PayPal order.
  postSessionTokens: {
    method: "post",
    path: "/payments/{payment_id}/post_session_tokens",
    timeoutMs: 30_000,
    isIdempotent: false,
    hasClientSecret: true,
  },
};

export type EndpointId = keyof typeof ENDPOINTS;

// Endpoints the pinned spec does not list yet (doc 28 §3.1); must stay optional.
// E2 is not in the pinned spec yet (doc 10 B11); the wire check says when to remove this.
export type EndpointsNotInSpec = "get /v1/sdk/configs/{platform}/sdk_config.json";
