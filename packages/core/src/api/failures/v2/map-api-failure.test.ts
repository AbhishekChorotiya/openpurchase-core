// Tests for the v2 error table, and that v1's is not the v2 one.
import { describe, expect, it } from "vitest";

import { IntegrationError } from "../../../errors/integration-error.js";
import { type ApiResponse, ApiTransportError } from "../../http/api-client.js";
import { mapApiFailure } from "../map-api-failure.js";
import { mapV2ApiFailure } from "./map-api-failure.js";

const messages = (code: string): string => `msg:${code}`;
const response = (status: number, body: unknown): ApiResponse => ({ status, headers: {}, body });
const envelope = (code: string): unknown => ({ error: { code, message: "backend text" } });
const v2 = (failure: ApiResponse | ApiTransportError) => mapV2ApiFailure(failure, messages, "v2");

describe("mapV2ApiFailure", () => {
  it("makes IR_01 an integration error naming what to check, never an expired session", () => {
    const failure = v2(response(401, envelope("IR_01")));
    expect(failure.kind).toBe("integration");
    if (failure.kind !== "integration") throw new Error("expected an integration failure");
    expect(failure.error).toBeInstanceOf(IntegrationError);
    expect(failure.error.code).toBe("invalid_credential");
    expect(failure.error.message).toMatch(/publishable key.*profile and session id/);
  });

  it("makes IR_37 the expired session", () => {
    expect(v2(response(404, envelope("IR_37")))).toMatchObject({
      kind: "error",
      error: {
        code: "session_expired",
        type: "session_error",
        backendCode: "IR_37",
        isRetryable: false,
      },
    });
  });

  it("makes IR_06 (a body the backend could not read) an internal error, not a request the shopper can fix", () => {
    expect(v2(response(400, envelope("IR_06")))).toMatchObject({
      kind: "error",
      error: { code: "internal_error", backendCode: "IR_06", isRetryable: false },
    });
  });

  it("names the prefix when no route matched (a 404 without the error envelope)", () => {
    for (const body of [undefined, "<html>", { message: "not found" }]) {
      const failure = v2(response(404, body));
      expect(failure.kind).toBe("integration");
      if (failure.kind !== "integration") throw new Error("expected an integration failure");
      expect(failure.error.message).toContain('"/v2/"');
    }
    const other = mapV2ApiFailure(response(404, undefined), messages, "v1");
    expect(other.kind === "integration" && other.error.message).toContain('"/v1/"');
  });

  it("maps transport failures and server errors as v1 does, and an unknown code to api_unexpected_response", () => {
    expect(v2(new ApiTransportError("timeout"))).toMatchObject({
      error: { code: "network_timeout", isRetryable: true },
    });
    expect(v2(response(503, undefined))).toMatchObject({
      error: { code: "internal_error", isRetryable: true },
    });
    expect(v2(response(400, envelope("IR_99")))).toMatchObject({
      error: { code: "api_unexpected_response", backendCode: "IR_99" },
    });
  });

  it("does not map the v1-only codes (IR_09, IR_14, IR_08) the v1 table owns", () => {
    for (const code of ["IR_09", "IR_14", "IR_08", "IR_52", "HE_02"]) {
      expect(v2(response(400, envelope(code)))).toMatchObject({
        kind: "error",
        error: { code: "api_unexpected_response" },
      });
    }
  });
});

describe("the v1 table is not the v2 one", () => {
  it("keeps IR_01 as an invalid publishable key and IR_37 unmapped on v1", () => {
    const rejected = mapApiFailure(response(401, envelope("IR_01")), messages);
    expect(rejected.kind === "integration" && rejected.error.code).toBe("invalid_publishable_key");
    expect(mapApiFailure(response(404, envelope("IR_37")), messages)).toMatchObject({
      error: { code: "api_unexpected_response" },
    });
    expect(mapApiFailure(response(400, envelope("IR_14")), messages)).toEqual({
      kind: "reconcile",
      backendCode: "IR_14",
    });
  });
});
