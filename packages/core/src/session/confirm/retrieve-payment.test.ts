// Tests for retrievePayment: E5 only, force_sync, status mapping and error values.
import { describe, expect, it } from "vitest";

import type { HttpRequest, HttpResponse } from "../../ports/http.js";
import type { Logger } from "../../telemetry/logger.js";
import { retrievePayment, type RetrievePaymentConfig } from "./retrieve-payment.js";

const logger: Logger = { log: () => undefined, flush: () => undefined, destroy: () => undefined };

const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

function configFor(
  respond: (request: HttpRequest) => HttpResponse,
  credential: RetrievePaymentConfig["credential"] = { clientSecret: "pay_123_secret_abc" }, // gitleaks:allow
): { config: RetrievePaymentConfig; requests: HttpRequest[] } {
  const requests: HttpRequest[] = [];
  return {
    requests,
    config: {
      publishableKey: "pk_snd_123",
      credential,
      apiBaseUrl: "https://api.example.test",
      locale: "en",
      client: { version: "0.0.0", source: "hyperswitch-web", platform: "web" },
      ports: {
        http: {
          send: (request) => {
            requests.push(request);
            return Promise.resolve(respond(request));
          },
        },
        clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined },
        device: {
          browserName: () => "Chrome",
          browserInfo: () => ({
            userAgent: "Chrome",
            language: "en",
            colorDepth: 24,
            screenHeight: 1,
            screenWidth: 1,
            timeZone: 0,
          }),
        },
      },
      nextId: () => "req-1",
      logger,
    },
  };
}

const payment = (status: string, over: object = {}) => ({
  payment_id: "pay_123",
  status,
  amount: 1000,
  currency: "USD",
  ...over,
});

describe("retrievePayment", () => {
  it("calls only E5 with force_sync=true and maps a succeeded payment", async () => {
    const { config, requests } = configFor(() => json(200, payment("succeeded")));

    const result = await retrievePayment(config);

    expect(result).toEqual({
      status: "succeeded",
      payment: {
        id: "pay_123",
        status: "succeeded",
        amount: 1000,
        currency: "USD",
        kind: "payment",
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url).toBe(
      "https://api.example.test/payments/pay_123?force_sync=true&client_secret=pay_123_secret_abc", // gitleaks:allow
    );
  });

  it.each([
    ["processing", "processing"],
    ["requires_capture", "requires_capture"],
  ])("maps %s to %s", async (wire, status) => {
    const { config } = configFor(() => json(200, payment(wire)));
    await expect(retrievePayment(config)).resolves.toMatchObject({ status });
  });

  it("maps a failed payment, whose method E5 does not name, to payment_failed with the decline message", async () => {
    const { config } = configFor(() =>
      json(200, payment("failed", { unified_code: "UE_9000", unified_message: "Declined." })),
    );
    await expect(retrievePayment(config)).resolves.toMatchObject({
      status: "failed",
      error: { code: "payment_failed", declineCode: "UE_9000", message: "Declined." },
    });
  });

  it.each([
    ["card", "card_declined"],
    ["wallet", "payment_failed"],
    ["bank_redirect", "payment_failed"],
  ])("maps a failed %s payment to %s", async (method, code) => {
    const { config } = configFor(() =>
      json(200, payment("failed", { payment_method: method, unified_code: "UE_9000" })),
    );
    await expect(retrievePayment(config)).resolves.toMatchObject({
      status: "failed",
      error: { code, declineCode: "UE_9000" },
    });
  });

  it("does not expose requires_customer_action", async () => {
    const { config } = configFor(() => json(200, payment("requires_customer_action")));
    await expect(retrievePayment(config)).resolves.toMatchObject({
      status: "failed",
      error: { code: "next_action_unsupported" },
    });
  });

  it("resolves { error } for an expired client secret", async () => {
    const { config } = configFor(() => json(400, { error: { code: "IR_08" } }));
    const result = await retrievePayment(config);
    expect(result).toMatchObject({ error: { code: "session_expired" } });
    expect(result.status).toBeUndefined();
  });

  it("resolves { error } for an unexpected body", async () => {
    const { config } = configFor(() => json(200, { nonsense: true }));
    await expect(retrievePayment(config)).resolves.toMatchObject({
      error: { code: "api_unexpected_response" },
    });
  });

  it("rejects with an IntegrationError for a rejected credential and a malformed one", async () => {
    const rejected = configFor(() => json(400, { error: { code: "IR_09" } }));
    await expect(retrievePayment(rejected.config)).rejects.toMatchObject({
      code: "invalid_credential",
    });
    const malformed = configFor(() => json(200, payment("succeeded")), { clientSecret: "nope" });
    await expect(retrievePayment(malformed.config)).rejects.toMatchObject({
      name: "IntegrationError",
    });
    expect(malformed.requests).toEqual([]);
  });

  it("resolves a retryable internal_error for a reconcile failure", async () => {
    const { config } = configFor(() => json(400, { error: { code: "IR_14" } }));
    await expect(retrievePayment(config)).resolves.toMatchObject({
      error: { code: "internal_error", isRetryable: true },
    });
  });

  it("asks the backend again on every call: nothing is cached", async () => {
    const { config, requests } = configFor(() => json(200, payment("processing")));
    await retrievePayment(config);
    await retrievePayment(config);
    expect(requests).toHaveLength(2);
  });
});
