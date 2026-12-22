// The TokenizationGateway: calls the v2 payment-method session routes and returns domain types. Its own small interface;
// the v1 PaymentsGateway shares nothing with it but the caller (`call.ts`) and the transport.
import type { Result } from "../../lib/result.js";
import { createCaller } from "../call.js";
import { credentialResourceId } from "../credential.js";
import { createV2ApiClient, type V2ApiClientConfig } from "../http/api-client.js";
import { type ApiFailure, type ErrorMessages } from "../failures/map-api-failure.js";
import { mapV2ApiFailure } from "../failures/v2/map-api-failure.js";
import {
  type PaymentMethodSessionState,
  readPaymentMethodSession,
} from "../readers/v2/payment-method-session.js";
import { readTokenizeResult, type TokenizeReading } from "../readers/v2/tokenize-result.js";
import {
  buildTokenizeRequest,
  type TokenizeRequestInput,
} from "../requests/v2/tokenize-request.js";
import type { WriteDrops } from "../requests/confirm/contributors/contributor.js";
import type { ContractReporter } from "../tolerant.js";

// An abort stops the request and any retry of it.
interface CallOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface TokenizationGateway {
  // Idempotent, so retried; `isSingleAttempt` sends it once, for a caller on a deadline.
  retrieveSession(
    options?: CallOptions & { readonly isSingleAttempt?: boolean },
  ): Promise<Result<PaymentMethodSessionState, ApiFailure>>;
  // Never retried: two confirms store two payment methods, and the backend has no guard.
  tokenize(
    input: TokenizeRequestInput,
    options?: CallOptions,
  ): Promise<Result<TokenizeReading, ApiFailure>>;
}

export interface TokenizationGatewayConfig extends V2ApiClientConfig {
  // The API version segment of this deployment (`v2`, or `v1` where the routes are served there).
  readonly pathPrefix: string;
  readonly messages: ErrorMessages;
  readonly reportContract: ContractReporter;
  // Told what a tokenize left out of its body (counts only).
  readonly reportDrops: (drops: WriteDrops) => void;
}

export function createV2TokenizationGateway(
  config: TokenizationGatewayConfig,
): TokenizationGateway {
  const { credential, messages, pathPrefix, reportContract, reportDrops } = config;
  const client = createV2ApiClient(config);
  const params = { prefix: pathPrefix, id: credentialResourceId(credential) };
  const call = createCaller({
    messages,
    mapFailure: (failure) => mapV2ApiFailure(failure, messages, pathPrefix),
  });

  return {
    retrieveSession({ signal, isSingleAttempt } = {}) {
      return call(
        () => client.send("retrievePaymentMethodSession", params, { signal, isSingleAttempt }),
        (body) => readPaymentMethodSession(body, reportContract),
      );
    },
    tokenize(input, { signal } = {}) {
      return call(
        () =>
          client.send("confirmPaymentMethodSession", params, {
            body: buildTokenizeRequest(input, {
              now: config.ports.clock.now(),
              onDrops: reportDrops,
            }),
            signal,
          }),
        (body) => readTokenizeResult(body, reportContract),
      );
    },
  };
}
