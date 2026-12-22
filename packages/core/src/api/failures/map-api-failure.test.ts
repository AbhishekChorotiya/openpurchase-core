// Tests for mapApiFailure and toOpError.
import { describe, expect, it } from "vitest";

import { IntegrationError } from "../../errors/integration-error.js";
import { type ApiResponse, ApiTransportError } from "../http/api-client.js";
import { mapApiFailure, toOpError } from "./map-api-failure.js";

const messages = (code: string): string => `msg:${code}`;

const response = (status: number, body: unknown, requestId?: string): ApiResponse => ({
  status,
  headers: {},
  body,
  ...(requestId !== undefined && { requestId }),
});

const envelope = (code: string): unknown => ({ error: { code } });

describe("toOpError", () => {
  it("builds the error from the code's type and the localized message", () => {
    expect(toOpError("card_declined", messages)).toEqual({
      type: "card_error",
      code: "card_declined",
      message: "msg:card_declined",
      isRetryable: false,
    });
  });

  it("omits backendCode and requestId when absent", () => {
    const error = toOpError("internal_error", messages);
    expect(Object.hasOwn(error, "backendCode")).toBe(false);
    expect(Object.hasOwn(error, "requestId")).toBe(false);
  });
});

describe("mapApiFailure", () => {
  it("maps transport failures to retryable network errors", () => {
    expect(mapApiFailure(new ApiTransportError("timeout"), messages)).toMatchObject({
      kind: "error",
      error: { code: "network_timeout", type: "network_error", isRetryable: true },
    });
    expect(mapApiFailure(new ApiTransportError("network"), messages)).toMatchObject({
      kind: "error",
      error: { code: "network_offline", isRetryable: true },
    });
  });

  it("maps 5xx to a retryable internal error with the request id", () => {
    expect(mapApiFailure(response(503, undefined, "req-9"), messages)).toMatchObject({
      kind: "error",
      error: { code: "internal_error", isRetryable: true, requestId: "req-9" },
    });
  });

  it("maps credential rejections to IntegrationError", () => {
    const failure = mapApiFailure(response(401, envelope("IR_01")), messages);
    expect(failure.kind).toBe("integration");
    if (failure.kind !== "integration") throw new Error("expected an integration failure");
    expect(failure.error).toBeInstanceOf(IntegrationError);
    expect(failure.error.code).toBe("invalid_publishable_key");

    const mismatch = mapApiFailure(response(400, envelope("IR_09")), messages);
    expect(mismatch).toMatchObject({ kind: "integration", error: { code: "invalid_credential" } });
  });

  it("maps IR_14 to reconcile", () => {
    expect(mapApiFailure(response(400, envelope("IR_14")), messages)).toEqual({
      kind: "reconcile",
      backendCode: "IR_14",
    });
  });

  it("maps known backend codes to their OpError code", () => {
    expect(mapApiFailure(response(400, envelope("IR_08"), "req-1"), messages)).toMatchObject({
      kind: "error",
      error: {
        code: "session_expired",
        type: "session_error",
        backendCode: "IR_08",
        requestId: "req-1",
        isRetryable: false,
      },
    });
  });

  it("maps connector errors to payment_failed", () => {
    expect(mapApiFailure(response(400, envelope("CE_01")), messages)).toMatchObject({
      kind: "error",
      error: { code: "payment_failed", backendCode: "CE_01" },
    });
  });

  it("maps unknown codes and non-envelope bodies to api_unexpected_response", () => {
    expect(mapApiFailure(response(400, envelope("ZZ_99")), messages)).toMatchObject({
      kind: "error",
      error: { code: "api_unexpected_response", backendCode: "ZZ_99" },
    });
    expect(mapApiFailure(response(404, "plain text"), messages)).toMatchObject({
      kind: "error",
      error: { code: "api_unexpected_response" },
    });
  });

  it("is not confused by prototype property names as codes", () => {
    expect(mapApiFailure(response(400, envelope("toString")), messages)).toMatchObject({
      kind: "error",
      error: { code: "api_unexpected_response", backendCode: "toString" },
    });
  });
});

describe("IR_04 naming a billing, shipping or email path", () => {
  const failure = (message: string) =>
    mapApiFailure(response(400, { error: { code: "IR_04", message } }, "req-4"), messages);

  it.each([
    ["Missing required param: payment_method_data.billing.address.city", "billing.address.city"],
    ["Missing required param: billing.address.line1", "billing.address.line1"],
    ["Missing required param: shipping.address.zip", "shipping.address.zip"],
    ["Missing required param: shipping.email", "shipping.email"],
    ["Missing required param: payment_method_data.billing.email", "email"],
    ["Missing required param: email", "email"],
    [
      "Missing required param: customer.document_details.document_type",
      "customer.document_details.document_type",
    ],
    ["Missing required param: metadata.note", "metadata.note"],
  ])("maps %s to field_required with the field id", (message, field) => {
    expect(failure(message)).toEqual({
      kind: "error",
      error: {
        type: "validation_error",
        code: "field_required",
        message: "msg:field_required",
        field,
        isRetryable: false,
        backendCode: "IR_04",
        requestId: "req-4",
      },
    });
  });

  it("ignores oversized, over-deep and policy-denied paths and bounds the message it reads", () => {
    const denied = [
      "Missing required param: payment_method_data.billing.__proto__.x",
      "Missing required param: payment_method_data.card.card_number",
      "Missing required param: mandate_data.customer_acceptance",
      "Missing required param: billing.a.b.c.d.e.f.g",
      `Missing required param: billing.address.${"x".repeat(130)}`,
      `${"y".repeat(600)} Missing required param: billing.address.city`,
    ];
    for (const message of denied) {
      expect(failure(message)).toMatchObject({ error: { code: "internal_error" } });
    }
  });

  it("keeps other IR_04 as internal_error and never echoes backend text", () => {
    for (const message of ["Missing required param: return_url", "Please send your email soon"]) {
      expect(failure(message)).toMatchObject({ error: { code: "internal_error" } });
    }
    expect(mapApiFailure(response(400, envelope("IR_04")), messages)).toMatchObject({
      error: { code: "internal_error" },
    });
    expect(
      JSON.stringify(failure("Missing required param: billing.address.city SECRET")),
    ).not.toContain("SECRET");
  });
});
