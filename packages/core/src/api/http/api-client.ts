// Creates the backend HTTP client: headers, timeouts, retries and response parsing.
import { type Backoff, retry, TimeoutError, timeoutSignal } from "../../runtime/async.js";
import { revealSensitive } from "../../lib/brand.js";
import type { ClockPort } from "../../ports/clock.js";
import type { HttpPort } from "../../ports/http.js";
import type { PaymentMethodSessionCredential, V1Credential } from "../credential.js";
import { type EndpointId, ENDPOINTS, type EndpointSpec } from "../endpoints/endpoints.js";
import { ENDPOINTS_V2 } from "../endpoints/v2/endpoints.js";

export interface ClientInfo {
  readonly version: string;
  // Sent as X-Client-Source; the Hyperswitch backend stores it as `client_source` (doc 10), so it keeps its value.
  readonly source: "hyperswitch-web" | "hyperswitch-rn";
  readonly platform: "web" | "ios" | "android";
  // Resolved SDK locale (BCP 47); the backend translates unified_message with it.
  readonly locale: string;
  readonly browserName?: string | undefined;
  // Origin of the merchant page (the boot `hostOrigin`). Only its hostname is sent, as `x-merchant-domain`, on the wallet
  // session-token calls: the backend validates the Apple Pay merchant session for that domain.
  readonly hostOrigin?: string | undefined;
}

// Non-2xx statuses are responses too, not errors.
export interface ApiResponse {
  readonly status: number;
  // Header names in lower case.
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  // from the response, else the one we sent
  readonly requestId?: string;
}

// No response arrived: offline, DNS, CORS, or the endpoint's timeout.
export class ApiTransportError extends Error {
  readonly reason: "network" | "timeout";
  override readonly name = "ApiTransportError";

  constructor(reason: "network" | "timeout", options?: { cause?: unknown }) {
    super(reason === "timeout" ? "Request timed out" : "Network request failed", options);
    this.reason = reason;
  }
}

export interface ApiClientConfig {
  readonly baseUrl: string;
  readonly publishableKey: string;
  readonly credential: V1Credential;
  readonly client: ClientInfo;
  readonly ports: { readonly http: HttpPort; readonly clock: ClockPort };
  readonly nextId: () => string;
}

// The v2 client authenticates by the token alone (no `api-key`, no client secret in a query or body) and sends no
// `X-Client-*` headers: the v2 backend does not read them.
export interface V2ApiClientConfig {
  readonly baseUrl: string;
  readonly credential: PaymentMethodSessionCredential;
  readonly locale: string;
  readonly ports: { readonly http: HttpPort; readonly clock: ClockPort };
  readonly nextId: () => string;
}

interface CallOptions {
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: object;
  readonly headers?: Readonly<Record<string, string>>;
  // Stops the call and its retries; the result is then a transport failure.
  readonly signal?: AbortSignal | undefined;
  // Sends a GET once even though it is idempotent: for a caller that has a deadline and no time for a retry.
  readonly isSingleAttempt?: boolean | undefined;
}

interface EndpointClient<Id extends string> {
  send(
    endpointId: Id,
    pathParams: Readonly<Record<string, string>>,
    options?: CallOptions,
  ): Promise<ApiResponse>;
}

const RETRY_BACKOFF: Backoff = { initialMs: 300, factor: 2, maxAttempts: 3 };

// A 5xx status inside a retry loop; after the last attempt it is unwrapped back into a response.
class RetryableStatus extends Error {
  readonly response: ApiResponse;

  constructor(response: ApiResponse) {
    super(`HTTP ${response.status}`);
    this.response = response;
  }
}

interface PreparedRequest {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

const isServerError = (status: number): boolean => status >= 500;

// Header spellings match `router/src/lib.rs`.
// SECURITY: the credential goes only into headers, the query or the body; never into logs.
function buildDefaultHeaders({
  client,
  credential,
  publishableKey,
}: Pick<ApiClientConfig, "client" | "credential" | "publishableKey">): Record<string, string> {
  return {
    "X-Client-Version": client.version,
    "X-Client-Source": client.source,
    "x-client-platform": client.platform,
    "Accept-Language": client.locale,
    ...(client.browserName !== undefined && { "x-browser-name": client.browserName }),
    ...(credential.type === "sdkAuthorization"
      ? { Authorization: revealSensitive(credential.token) }
      : { "api-key": publishableKey }),
  };
}

export function createApiClient(config: ApiClientConfig): EndpointClient<EndpointId> {
  const { credential, ports } = config;
  return createEndpointClient(ENDPOINTS, {
    baseUrl: config.baseUrl,
    headers: buildDefaultHeaders(config),
    // `client_secret` goes in the JSON body of a POST and in the query of a GET.
    secret:
      credential.type === "clientSecret"
        ? { client_secret: revealSensitive(credential.clientSecret) }
        : undefined,
    ports,
    nextId: config.nextId,
  });
}

export function createV2ApiClient(
  config: V2ApiClientConfig,
): EndpointClient<keyof typeof ENDPOINTS_V2> {
  return createEndpointClient(ENDPOINTS_V2, {
    baseUrl: config.baseUrl,
    // SECURITY: the credential goes only into this header, never into a query, a body or a log.
    headers: {
      Authorization: revealSensitive(config.credential.token),
      "Accept-Language": config.locale,
    },
    secret: undefined,
    ports: config.ports,
    nextId: config.nextId,
  });
}

interface EndpointClientConfig {
  readonly baseUrl: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly secret: Readonly<Record<string, string>> | undefined;
  readonly ports: { readonly http: HttpPort; readonly clock: ClockPort };
  readonly nextId: () => string;
}

// GETs retry on network failure, timeout or 5xx (2 extra attempts); POSTs never retry — confirm reconciles via E5.
function createEndpointClient<Id extends string>(
  endpoints: Readonly<Record<Id, EndpointSpec>>,
  { baseUrl, headers, secret, ports: { http, clock }, nextId }: EndpointClientConfig,
): EndpointClient<Id> {
  const buildRequest = (
    endpoint: EndpointSpec,
    pathParams: Readonly<Record<string, string>>,
    { query, body, headers: callHeaders }: CallOptions,
  ): PreparedRequest => {
    const isPost = endpoint.method === "post";
    const endpointSecret = endpoint.hasClientSecret ? secret : undefined;
    return {
      url: buildUrl(
        baseUrl,
        endpoint.path,
        pathParams,
        isPost ? query : { ...query, ...endpointSecret },
      ),
      headers: {
        ...headers,
        ...callHeaders,
        ...(isPost && { "Content-Type": "application/json" }),
      },
      ...(isPost && { body: JSON.stringify({ ...body, ...endpointSecret }) }),
    };
  };

  const sendOnce = async (
    endpoint: EndpointSpec,
    request: PreparedRequest,
    signal: AbortSignal | undefined,
  ): Promise<ApiResponse> => {
    const requestId = nextId();
    const timeout = timeoutSignal(endpoint.timeoutMs, { clock, signal });
    let response;
    try {
      response = await http.send({
        ...request,
        method: endpoint.method === "get" ? "GET" : "POST",
        headers: { ...request.headers, "X-Request-Id": requestId },
        signal: timeout.signal,
      });
    } catch (error) {
      const reason = timeout.signal.reason instanceof TimeoutError ? "timeout" : "network";
      throw new ApiTransportError(reason, { cause: error });
    } finally {
      timeout.clear();
    }
    return {
      status: response.status,
      headers: response.headers,
      body: parseJson(response.body),
      requestId: response.headers["x-request-id"] ?? requestId,
    };
  };

  const sendWithRetry = async (
    endpoint: EndpointSpec,
    request: PreparedRequest,
    signal: AbortSignal | undefined,
  ): Promise<ApiResponse> => {
    try {
      return await retry(
        async () => {
          const response = await sendOnce(endpoint, request, signal);
          if (isServerError(response.status)) throw new RetryableStatus(response);
          return response;
        },
        {
          clock,
          signal,
          backoff: RETRY_BACKOFF,
          shouldRetry: (error) =>
            error instanceof ApiTransportError || error instanceof RetryableStatus,
        },
      );
    } catch (error) {
      // After the last attempt a 5xx is still a response, not an exception.
      if (error instanceof RetryableStatus) return error.response;
      throw error;
    }
  };

  return {
    async send(endpointId, pathParams, options = {}) {
      const endpoint = endpoints[endpointId];
      const request = buildRequest(endpoint, pathParams, options);
      return endpoint.isIdempotent && options.isSingleAttempt !== true
        ? sendWithRetry(endpoint, request, options.signal)
        : sendOnce(endpoint, request, options.signal);
    },
  };
}

function buildUrl(
  baseUrl: string,
  path: string,
  pathParams: Readonly<Record<string, string>>,
  query: Readonly<Record<string, string>> = {},
): string {
  const filled = path.replace(/\{(\w+)\}/g, (...[, name]: string[]) => {
    const value = name === undefined ? undefined : pathParams[name];
    if (value === undefined) throw new Error(`Missing path parameter ${name}`);
    return encodeURIComponent(value);
  });
  const search = Object.entries(query)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  return `${baseUrl.replace(/\/+$/, "")}${filled}${search ? `?${search}` : ""}`;
}

function parseJson(text: string): unknown {
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
