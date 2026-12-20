// The v1 PaymentsGateway: calls the client endpoints and returns domain types.
import { err, ok, type Result } from "../lib/result.js";
import { hostnameOfOrigin } from "../lib/url-policy.js";
import {
  type ApiClientConfig,
  type ApiResponse,
  ApiTransportError,
  createApiClient,
} from "./http/api-client.js";
import {
  type ApiFailure,
  type ErrorMessages,
  mapApiFailure,
  toOpError,
} from "./map-api-failure.js";
import { type PaymentUpdate, readPayment } from "./readers/payment.js";
import {
  type MethodIndicator,
  type PollStatus,
  readAuthentication,
  readPollStatus,
  type ThreeDsAuthentication,
} from "./readers/three-ds.js";
import { type PaymentMethodList, readPaymentMethodList } from "./readers/payment-method-list.js";
import { readSdkConfig, type SdkConfig } from "./readers/sdk-config.js";
import {
  type PostSessionTokens,
  readPostSessionTokens,
} from "./readers/session-tokens/post-session-tokens.js";
import {
  readSessionTokens,
  type SessionTokens,
} from "./readers/session-tokens/read-session-tokens.js";
import { type SessionTokenWallet } from "./readers/session-tokens/session-token-entry.js";
import type { ContractReporter } from "./tolerant.js";
import type { ConfirmRequestInput } from "./requests/confirm/confirm-request-input.js";
import { buildConfirmRequest } from "./requests/confirm/build-confirm-request.js";
import type { WriteDrops } from "./requests/confirm/contributors/contributor.js";
import {
  buildPostSessionTokensRequest,
  buildSessionTokensRequest,
} from "./requests/session-tokens-request.js";

// Marks a confirm sent by the SDK (as opposed to a merchant server).
const CONFIRM_SOURCE_HEADER = "X-Payment-Confirm-Source";
const CONFIRM_SOURCE_SDK = "sdk";
// The merchant page's hostname; the backend validates the Apple Pay merchant session for it. Wallet session-token calls only.
const MERCHANT_DOMAIN_HEADER = "x-merchant-domain";
// 3DS device channel: browser.
const BROWSER_DEVICE_CHANNEL = "BRW";

const isSuccessStatus = (status: number): boolean => status >= 200 && status < 300;

// An abort stops the request and any retry of it.
interface CallOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface PaymentsGateway {
  loadPaymentMethodList(options?: CallOptions): Promise<Result<PaymentMethodList, ApiFailure>>;
  // Never retried: a lost response is reconciled with retrievePayment instead.
  confirmPayment(
    input: ConfirmRequestInput,
    options?: CallOptions,
  ): Promise<Result<PaymentUpdate, ApiFailure>>;
  // `isSingleAttempt` sends it once, without the GET retries, for a caller on a deadline.
  retrievePayment(
    input: { forceSync: boolean; isSingleAttempt?: boolean },
    options?: CallOptions,
  ): Promise<Result<PaymentUpdate, ApiFailure>>;
  // E6. Never retried and always sent to the fixed endpoint: a lost response is reconciled with retrievePayment instead.
  authenticate3ds(
    input: { methodIndicator: MethodIndicator },
    options?: CallOptions,
  ): Promise<Result<ThreeDsAuthentication, ApiFailure>>;
  // E7. Never retried, like E6.
  completeAuthorize(
    input: { methodIndicator: MethodIndicator },
    options?: CallOptions,
  ): Promise<Result<PaymentUpdate, ApiFailure>>;
  // E8. Idempotent, so retried; carries no client secret.
  pollStatus(
    input: { pollId: string },
    options?: CallOptions,
  ): Promise<Result<PollStatus, ApiFailure>>;
  // E2. Idempotent, so retried. The platform segment comes from the client info.
  loadSdkConfig(options?: CallOptions): Promise<Result<SdkConfig, ApiFailure>>;
  // E3. Never retried (a repeat makes the backend call Apple again). An empty `wallets` asks for every wallet.
  loadSessionTokens(
    input: { wallets: readonly SessionTokenWallet[] },
    options?: CallOptions,
  ): Promise<Result<SessionTokens, ApiFailure>>;
  // E9. Never retried (it creates the PayPal order).
  postSessionTokens(
    input: { wallet: SessionTokenWallet },
    options?: CallOptions,
  ): Promise<Result<PostSessionTokens, ApiFailure>>;
}

interface PaymentsGatewayConfig extends ApiClientConfig {
  readonly messages: ErrorMessages;
  readonly reportContract: ContractReporter;
  // Told what a confirm left out of its body (counts only).
  readonly reportDrops: (drops: WriteDrops) => void;
}

export function createV1Gateway(config: PaymentsGatewayConfig): PaymentsGateway {
  const { credential, messages, reportContract, reportDrops } = config;
  const client = createApiClient(config);
  const paymentParams = { payment_id: credential.paymentId };
  // Left out when the origin is unknown or not a plain hostname: the backend then uses the domain configured for the merchant.
  const merchantDomain = config.client.hostOrigin && hostnameOfOrigin(config.client.hostOrigin);
  const walletHeaders = merchantDomain ? { [MERCHANT_DOMAIN_HEADER]: merchantDomain } : {};

  const unexpectedResponse = (requestId: string | undefined): ApiFailure => ({
    kind: "error",
    error: toOpError("api_unexpected_response", messages, { requestId }),
  });

  const call = async <T>(
    send: () => Promise<ApiResponse>,
    read: (body: unknown) => T | undefined,
  ): Promise<Result<T, ApiFailure>> => {
    let response;
    try {
      response = await send();
    } catch (error) {
      if (error instanceof ApiTransportError) return err(mapApiFailure(error, messages));
      throw error;
    }
    if (!isSuccessStatus(response.status)) return err(mapApiFailure(response, messages));
    const value = read(response.body);
    if (value !== undefined) return ok(value);
    return err(unexpectedResponse(response.requestId));
  };

  return {
    loadPaymentMethodList({ signal } = {}) {
      return call(
        () => client.send("paymentMethodList", paymentParams, { signal }),
        (body) => readPaymentMethodList(body, reportContract, config.ports.clock.now()),
      );
    },
    confirmPayment(input, { signal } = {}) {
      return call(
        () =>
          client.send("confirmPayment", paymentParams, {
            body: buildConfirmRequest(input, {
              locale: config.client.locale,
              now: config.ports.clock.now(),
              onDrops: reportDrops,
            }),
            headers: { [CONFIRM_SOURCE_HEADER]: CONFIRM_SOURCE_SDK },
            signal,
          }),
        (body) => readPayment(body, "confirmPayment", reportContract),
      );
    },
    retrievePayment({ forceSync, isSingleAttempt }, { signal } = {}) {
      return call(
        () =>
          client.send("retrievePayment", paymentParams, {
            query: { force_sync: String(forceSync) },
            signal,
            isSingleAttempt,
          }),
        (body) => readPayment(body, "retrievePayment", reportContract),
      );
    },
    authenticate3ds({ methodIndicator }, { signal } = {}) {
      return call(
        () =>
          client.send("threeDsAuthentication", paymentParams, {
            body: {
              device_channel: BROWSER_DEVICE_CHANNEL,
              threeds_method_comp_ind: methodIndicator,
            },
            signal,
          }),
        (body) => readAuthentication(body, reportContract),
      );
    },
    completeAuthorize({ methodIndicator }, { signal } = {}) {
      return call(
        () =>
          client.send("completeAuthorize", paymentParams, {
            body: { threeds_method_comp_ind: methodIndicator },
            signal,
          }),
        (body) => readPayment(body, "completeAuthorize", reportContract),
      );
    },
    pollStatus({ pollId }, { signal } = {}) {
      return call(
        () => client.send("pollStatus", { poll_id: pollId }, { signal }),
        (body) => readPollStatus(body, reportContract),
      );
    },
    loadSdkConfig({ signal } = {}) {
      return call(
        () => client.send("sdkConfig", { platform: config.client.platform }, { signal }),
        (body) => readSdkConfig(body, reportContract),
      );
    },
    loadSessionTokens({ wallets }, { signal } = {}) {
      return call(
        () =>
          client.send(
            "sessionTokens",
            {},
            {
              body: buildSessionTokensRequest(credential.paymentId, wallets),
              headers: walletHeaders,
              signal,
            },
          ),
        (body) => readSessionTokens(body, reportContract),
      );
    },
    postSessionTokens({ wallet }, { signal } = {}) {
      return call(
        () =>
          client.send("postSessionTokens", paymentParams, {
            body: buildPostSessionTokensRequest(wallet),
            headers: walletHeaders,
            signal,
          }),
        (body) => readPostSessionTokens(body, reportContract),
      );
    },
  };
}
