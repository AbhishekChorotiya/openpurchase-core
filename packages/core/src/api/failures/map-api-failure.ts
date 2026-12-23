// Maps a failed API call to what the flow should do next.
import { OP_ERROR_TYPES, type OpErrorCode, type IntegrationErrorCode } from "../../errors/codes.js";
import type { OpError } from "../../errors/op-error.js";
import { isRecord } from "../../lib/narrow.js";
import { IntegrationError } from "../../errors/integration-error.js";
import { type ApiResponse, ApiTransportError } from "../http/api-client.js";
import { fieldIdOfTarget, isAllowedWritePath, parseTarget } from "../../forms/write-path.js";
import { readBackendErrorCode } from "../readers/api-error.js";

export type ApiFailure =
  | { readonly kind: "error"; readonly error: OpError }
  | { readonly kind: "integration"; readonly error: IntegrationError }
  // reconcile: the payment moved on elsewhere (e.g. another tab confirmed it); retrieve and continue.
  | { readonly kind: "reconcile"; readonly backendCode: string };

export type ErrorMessages = (code: OpErrorCode) => string;

type Mapping =
  OpErrorCode | "reconcile" | { readonly integration: readonly [IntegrationErrorCode, string] };

// What a backend error code means: one table per API version, each owned by its gateway.
export type BackendCodeTable = Readonly<Record<string, Mapping>>;

const BY_BACKEND_CODE: BackendCodeTable = {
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

function lookupBackendMapping(table: BackendCodeTable, code: string): Mapping | undefined {
  return Object.hasOwn(table, code) ? table[code] : undefined;
}

const MAX_MESSAGE_LENGTH = 512;
const MAX_PATH_LENGTH = 120;
const MAX_PATH_SEGMENTS = 6;
const PATH_SEGMENT = /^[a-z0-9_]{1,40}$/;
// Any dotted token (two or more segments); the write-path denylist decides whether it is a field the form could write.
const MISSING_PATH = /(?:^|[^a-z0-9_.])([a-z0-9_]+(?:\.[a-z0-9_]+)+)(?![a-z0-9_]|\.[a-z0-9_])/g;
// A bare `email` counts only as the named param (`...: email`), not as a word in a sentence.
const MISSING_EMAIL = /:\s*`?email`?\s*\.?$/;
const BILLING_EMAIL_ID = new Set(["email", "payment_method_data.billing.email", "billing.email"]);

// IR_04 (missing required param) naming a billing, shipping or email path: the form engine's field id.
// SECURITY: only the matched path is kept (letters, digits, `_`, `.`); the rest of the backend text is dropped.
function readMissingFieldId(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  const error = body["error"];
  if (!isRecord(error)) return undefined;
  const message = error["message"];
  if (typeof message !== "string") return undefined;
  // Bounded before any matching, so a huge backend message costs nothing.
  const text = message.slice(0, MAX_MESSAGE_LENGTH).toLowerCase();
  for (const match of text.matchAll(MISSING_PATH)) {
    const id = fieldIdOfPath(match[1]);
    if (id !== undefined) return id;
  }
  return MISSING_EMAIL.test(text) ? "email" : undefined;
}

// The same write-path policy the confirm body uses: an id the form could never write is not a field.
function fieldIdOfPath(path: string | undefined): string | undefined {
  if (path === undefined || !isPathShaped(path)) return undefined;
  if (BILLING_EMAIL_ID.has(path)) return "email";
  const target = parseTarget(path.startsWith("billing.") ? `payment_method_data.${path}` : path);
  if (target === undefined || !isAllowedWritePath(target.path, { intentHasEmail: false })) {
    return undefined;
  }
  return fieldIdOfTarget(target);
}

function isPathShaped(path: string): boolean {
  if (path.length > MAX_PATH_LENGTH) return false;
  const segments = path.split(".");
  return segments.length <= MAX_PATH_SEGMENTS && segments.every((s) => PATH_SEGMENT.test(s));
}

function mapResponseFailure(
  table: BackendCodeTable,
  failure: ApiResponse,
  messages: ErrorMessages,
): ApiFailure {
  const { status, requestId } = failure;
  if (status >= SERVER_ERROR_STATUS) {
    return opError(messages, "internal_error", { isRetryable: true, requestId });
  }
  const code = readBackendErrorCode(failure.body);
  if (code === undefined) return opError(messages, "api_unexpected_response", { requestId });

  if (code === "IR_04") {
    const field = readMissingFieldId(failure.body);
    if (field !== undefined) {
      return {
        kind: "error",
        error: {
          ...toOpError("field_required", messages, { backendCode: code, requestId }),
          field,
        },
      };
    }
  }
  const mapped = lookupBackendMapping(table, code);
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
export function mapApiFailureWith(
  table: BackendCodeTable,
  failure: ApiResponse | ApiTransportError,
  messages: ErrorMessages,
): ApiFailure {
  return failure instanceof ApiTransportError
    ? mapTransportFailure(failure, messages)
    : mapResponseFailure(table, failure, messages);
}

// The v1 table.
export function mapApiFailure(
  failure: ApiResponse | ApiTransportError,
  messages: ErrorMessages,
): ApiFailure {
  return mapApiFailureWith(BY_BACKEND_CODE, failure, messages);
}
