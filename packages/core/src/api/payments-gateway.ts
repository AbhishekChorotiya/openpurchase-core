// The v1 PaymentsGateway: calls the client endpoints and returns domain types.
import { err, ok, type Result } from "../lib/result.js";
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
import type { ContractReporter } from "./readers/tolerant.js";
import type { ConfirmRequestInput } from "./requests/confirm/confirm-request-input.js";
import { buildConfirmRequest } from "./requests/confirm/build-confirm-request.js";

// Marks a confirm sent by the SDK (as opposed to a merchant server).
const CONFIRM_SOURCE_HEADER = "X-Payment-Confirm-Source";
const CONFIRM_SOURCE_SDK = "sdk";
// 3DS device channel: browser.
const BROWSER_DEVICE_CHANNEL = "BRW";

const isSuccessStatus = (status: number): boolean => status >= 200 && status < 300;

export interface PaymentsGateway {
  loadPaymentMethodList(): Promise<Result<PaymentMethodList, ApiFailure>>;
  // Never retried: a lost response is reconciled with retrievePayment instead.
  confirmCard(input: ConfirmRequestInput): Promise<Result<PaymentUpdate, ApiFailure>>;
  retrievePayment(options: { forceSync: boolean }): Promise<Result<PaymentUpdate, ApiFailure>>;
  // E6. Never retried and always sent to the fixed endpoint: a lost response is reconciled with retrievePayment instead.
  authenticate3ds(input: {
    methodIndicator: MethodIndicator;
  }): Promise<Result<ThreeDsAuthentication, ApiFailure>>;
  // E7. Never retried, like E6.
  completeAuthorize(input: {
    methodIndicator: MethodIndicator;
  }): Promise<Result<PaymentUpdate, ApiFailure>>;
  // E8. Idempotent, so retried; carries no client secret.
  pollStatus(input: { pollId: string }): Promise<Result<PollStatus, ApiFailure>>;
  // E2. Idempotent, so retried. The platform segment comes from the client info.
  loadSdkConfig(options?: {
    readonly signal?: AbortSignal;
  }): Promise<Result<SdkConfig, ApiFailure>>;
}

interface PaymentsGatewayConfig extends ApiClientConfig {
  readonly messages: ErrorMessages;
  readonly reportContract: ContractReporter;
}

export function createV1Gateway(config: PaymentsGatewayConfig): PaymentsGateway {
  const { credential, messages, reportContract } = config;
  const client = createApiClient(config);
  const paymentParams = { payment_id: credential.paymentId };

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
    loadPaymentMethodList() {
      return call(
        () => client.send("paymentMethodList", paymentParams),
        (body) => readPaymentMethodList(body, reportContract, config.ports.clock.now()),
      );
    },
    confirmCard(input) {
      return call(
        () =>
          client.send("confirmPayment", paymentParams, {
            body: buildConfirmRequest(input, {
              locale: config.client.locale,
              now: config.ports.clock.now(),
            }),
            headers: { [CONFIRM_SOURCE_HEADER]: CONFIRM_SOURCE_SDK },
          }),
        (body) => readPayment(body, "confirmPayment", reportContract),
      );
    },
    retrievePayment({ forceSync }) {
      return call(
        () =>
          client.send("retrievePayment", paymentParams, {
            query: { force_sync: String(forceSync) },
          }),
        (body) => readPayment(body, "retrievePayment", reportContract),
      );
    },
    authenticate3ds({ methodIndicator }) {
      return call(
        () =>
          client.send("threeDsAuthentication", paymentParams, {
            body: {
              device_channel: BROWSER_DEVICE_CHANNEL,
              threeds_method_comp_ind: methodIndicator,
            },
          }),
        (body) => readAuthentication(body, reportContract),
      );
    },
    completeAuthorize({ methodIndicator }) {
      return call(
        () =>
          client.send("completeAuthorize", paymentParams, {
            body: { threeds_method_comp_ind: methodIndicator },
          }),
        (body) => readPayment(body, "completeAuthorize", reportContract),
      );
    },
    pollStatus({ pollId }) {
      return call(
        () => client.send("pollStatus", { poll_id: pollId }),
        (body) => readPollStatus(body, reportContract),
      );
    },
    loadSdkConfig({ signal } = {}) {
      return call(
        () => client.send("sdkConfig", { platform: config.client.platform }, { signal }),
        (body) => readSdkConfig(body, reportContract),
      );
    },
  };
}
