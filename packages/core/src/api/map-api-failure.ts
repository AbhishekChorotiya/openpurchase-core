// Maps a failed API call to what the flow should do next.
import {
  OP_ERROR_TYPES,
  type OpError,
  type OpErrorCode,
  IntegrationError,
  type IntegrationErrorCode,
} from "../errors/index.js";
import { type ApiResponse, ApiTransportError } from "./http/api-client.js";
import { readBackendErrorCode } from "./readers/api-error.js";

export type ApiFailure =
  | { readonly kind: "error"; readonly error: OpError }
  | { readonly kind: "integration"; readonly error: IntegrationError }
  // reconcile: the payment moved on elsewhere (e.g. another tab confirmed it); retrieve and continue.
  | { readonly kind: "reconcile"; readonly backendCode: string };

export type ErrorMessages = (code: OpErrorCode) => string;

type Mapping =
  OpErrorCode | "reconcile" | { readonly integration: readonly [IntegrationErrorCode, string] };

const BY_BACKEND_CODE: Readonly<Record<string, Mapping>> = {
  IR_01: {
    integration: [
      "invalid_publishable_key",
      "The publishable key was rejected by the server. Check that it belongs to this environment.",
    ],
  },
  IR_09: {
    integration: ["invalid_credential", "The client secret does not belong to this payment."],
  },
  HE_02: { integration: ["invalid_credential", "The payment for this credential was not found."] },
  IR_04: "internal_error",
  IR_05: "internal_error",
  IR_06: "internal_error",
  IR_07: "internal_error",
  IR_08: "session_expired",
  IR_52: "session_expired",
  IR_14: "reconcile",
  // Confirm on a payment that already moved on (`PreconditionFailed`, payment_confirm.rs).
  IR_16: "reconcile",
  IR_39: "payment_method_unavailable",
};

export function toOpError(
  code: OpErrorCode,
  messages: ErrorMessages,
  extra: { isRetryable?: boolean; backendCode?: string; requestId?: string | undefined } = {},
): OpError {
  const { isRetryable = false, backendCode, requestId } = extra;
  return {
    type: OP_ERROR_TYPES[code],
    code,
    message: messages(code),
    isRetryable,
    ...(backendCode !== undefined && { backendCode }),
    ...(requestId !== undefined && { requestId }),
  };
}

const SERVER_ERROR_STATUS = 500;
// Connector errors, and codes newer than this SDK.
const CONNECTOR_ERROR_PREFIX = "CE_";

const opError = (
  messages: ErrorMessages,
  code: OpErrorCode,
  extra?: Parameters<typeof toOpError>[2],
): ApiFailure => ({
  kind: "error",
  error: toOpError(code, messages, extra),
});

function mapTransportFailure(failure: ApiTransportError, messages: ErrorMessages): ApiFailure {
  return opError(messages, failure.reason === "timeout" ? "network_timeout" : "network_offline", {
    isRetryable: true,
  });
}

function lookupBackendMapping(code: string): Mapping | undefined {
  return Object.hasOwn(BY_BACKEND_CODE, code) ? BY_BACKEND_CODE[code] : undefined;
}

function mapResponseFailure(failure: ApiResponse, messages: ErrorMessages): ApiFailure {
  const { status, requestId } = failure;
  if (status >= SERVER_ERROR_STATUS) {
    return opError(messages, "internal_error", { isRetryable: true, requestId });
  }
  const code = readBackendErrorCode(failure.body);
  if (code === undefined) return opError(messages, "api_unexpected_response", { requestId });

  const mapped = lookupBackendMapping(code);
  if (mapped === "reconcile") return { kind: "reconcile", backendCode: code };
  if (typeof mapped === "object") {
    const [integrationCode, message] = mapped.integration;
    return { kind: "integration", error: new IntegrationError(integrationCode, message) };
  }
  if (mapped !== undefined) return opError(messages, mapped, { backendCode: code, requestId });
  if (code.startsWith(CONNECTOR_ERROR_PREFIX)) {
    return opError(messages, "payment_failed", { backendCode: code, requestId });
  }
  return opError(messages, "api_unexpected_response", { backendCode: code, requestId });
}

// Backend `message` text is never shown: it is not translated and may contain internal detail.
export function mapApiFailure(
  failure: ApiResponse | ApiTransportError,
  messages: ErrorMessages,
): ApiFailure {
  return failure instanceof ApiTransportError
    ? mapTransportFailure(failure, messages)
    : mapResponseFailure(failure, messages);
}
