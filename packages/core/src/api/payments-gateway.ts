// The v1 PaymentsGateway: calls the client endpoints and returns domain types.
import { err, ok, type Result } from "../lib/index.js";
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
import type { ContractReporter } from "./readers/tolerant.js";
import type { ConfirmRequestInput } from "./requests/confirm/confirm-request-input.js";
import { buildConfirmRequest } from "./requests/confirm/build-confirm-request.js";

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
}

interface PaymentsGatewayConfig extends ApiClientConfig {
  readonly messages: ErrorMessages;
  readonly reportContract: ContractReporter;
}

export function createV1Gateway(config: PaymentsGatewayConfig): PaymentsGateway {
  const { credential, messages, reportContract } = config;
  const client = createApiClient(config);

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
    if (response.status < 200 || response.status >= 300) {
      return err(mapApiFailure(response, messages));
    }
    const value = read(response.body);
    if (value !== undefined) return ok(value);
    const { requestId } = response;
    return err({
      kind: "error",
      error: toOpError("api_unexpected_response", messages, { requestId }),
    });
  };

  return {
    loadPaymentMethodList() {
      return call(
        () => client.send("paymentMethodList", { payment_id: credential.paymentId }),
        (body) => readPaymentMethodList(body, reportContract, config.ports.clock.now()),
      );
    },
    confirmCard(input) {
      return call(
        () =>
          client.send(
            "confirmPayment",
            { payment_id: credential.paymentId },
            {
              body: buildConfirmRequest(input, {
                locale: config.client.locale,
                now: config.ports.clock.now(),
              }),
              headers: { "X-Payment-Confirm-Source": "sdk" },
            },
          ),
        (body) => readPayment(body, "confirmPayment", reportContract),
      );
    },
    retrievePayment({ forceSync }) {
      return call(
        () =>
          client.send(
            "retrievePayment",
            { payment_id: credential.paymentId },
            { query: { force_sync: String(forceSync) } },
          ),
        (body) => readPayment(body, "retrievePayment", reportContract),
      );
    },
    authenticate3ds({ methodIndicator }) {
      return call(
        () =>
          client.send(
            "threeDsAuthentication",
            { payment_id: credential.paymentId },
            { body: { device_channel: "BRW", threeds_method_comp_ind: methodIndicator } },
          ),
        (body) => readAuthentication(body, reportContract),
      );
    },
    completeAuthorize({ methodIndicator }) {
      return call(
        () =>
          client.send(
            "completeAuthorize",
            { payment_id: credential.paymentId },
            { body: { threeds_method_comp_ind: methodIndicator } },
          ),
        (body) => readPayment(body, "completeAuthorize", reportContract),
      );
    },
    pollStatus({ pollId }) {
      return call(
        () => client.send("pollStatus", { poll_id: pollId }),
        (body) => readPollStatus(body, reportContract),
      );
    },
  };
}
