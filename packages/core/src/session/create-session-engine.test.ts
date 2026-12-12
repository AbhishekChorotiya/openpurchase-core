// Tests for createSessionEngine's load and error paths.
import { describe, expect, it, vi } from "vitest";

import { IntegrationError } from "../errors/index.js";
import { markSensitive, ok } from "../lib/index.js";
import type { HttpRequest, HttpResponse, NextActionHost } from "../ports/index.js";
import type { Logger } from "../telemetry/index.js";
import type { SecureParts } from "./providers/secure-input.js";
import { createSessionEngine, type SessionEngineConfig } from "./create-session-engine.js";

const noopLogger: Logger = {
  log: () => undefined,
  flush: () => undefined,
  destroy: () => undefined,
};

const idleHost: NextActionHost = {
  navigate: () => Promise.resolve({ accepted: false }),
  runDdc: () => Promise.resolve({ kind: "timeout" }),
  runThreeDsMethod: () => Promise.resolve({ kind: "timeout" }),
  runAuthorize: () => Promise.resolve({ kind: "timeout" }),
};

function engineConfig(
  respond: (request: HttpRequest) => HttpResponse,
  extra: Partial<SessionEngineConfig> = {},
  host: NextActionHost = idleHost,
): {
  config: SessionEngineConfig;
  requests: HttpRequest[];
} {
  const requests: HttpRequest[] = [];
  const config: SessionEngineConfig = {
    publishableKey: "pk_snd_123",
    credential: { clientSecret: "pay_123_secret_abc" }, // gitleaks:allow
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
      // Timers are collected, never fired: nothing in these tests waits on time.
      clock: { now: () => 1_700_000_000_000, setTimeout: () => 0, clearTimeout: () => undefined },
      device: {
        browserName: () => "Chrome",
        browserInfo: () => ({
          userAgent: "Chrome",
          language: "en",
          colorDepth: 24,
          screenHeight: 900,
          screenWidth: 1440,
          timeZone: 0,
        }),
      },
      host,
    },
    nextId: () => "req-1",
    logger: noopLogger,
    ...extra,
  };
  return { config, requests };
}

const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

const listBody = (intentOver: object = {}): unknown => ({
  payment_methods_enabled: [
    {
      payment_method: "card",
      payment_method_type: "credit",
      card_networks: ["Visa"],
      customer_acceptance_support: "supported",
    },
  ],
  intent_data: {
    payment_id: "pay_123",
    status: "requires_payment_method",
    amount: 1000,
    ...intentOver,
  },
});

describe("createSessionEngine", () => {
  it("loads E1 and resolves ready, authenticating with the client secret", async () => {
    const { config, requests } = engineConfig(() => json(200, listBody()));
    const result = await createSessionEngine(config);
    if (!result.ok) throw new Error("expected the engine to load");

    const snapshot = result.value.snapshot.getState();
    expect(snapshot.id).toBe("pay_123");
    expect(snapshot.state).toBe("ready");
    expect(snapshot.payment.status).toBe("requires_payment_method");
    expect(snapshot.paymentMethods).toHaveLength(1);

    const request = requests[0];
    expect(request?.method).toBe("GET");
    expect(request?.url).toBe(
      "https://api.example.test/payments/pay_123/client?client_secret=pay_123_secret_abc", // gitleaks:allow
    );
    expect(request?.headers["api-key"]).toBe("pk_snd_123");
    expect(request?.headers["X-Request-Id"]).toBe("req-1");
    expect(request?.headers["X-Client-Source"]).toBe("hyperswitch-web");
    expect(request?.headers["Accept-Language"]).toBe("en");
    expect(request?.headers["x-browser-name"]).toBe("Chrome");

    result.value.destroy();
  });

  it("resolves completed for a payment in a terminal status", async () => {
    const { config } = engineConfig(() => json(200, listBody({ status: "succeeded" })));
    const result = await createSessionEngine(config);
    if (!result.ok) throw new Error("expected the engine to load");
    expect(result.value.snapshot.getState().state).toBe("completed");
    result.value.destroy();
  });

  it("resolves expired with an empty snapshot when the backend says IR_08", async () => {
    const { config } = engineConfig(() => json(400, { error: { code: "IR_08" } }));
    const result = await createSessionEngine(config);
    if (!result.ok) throw new Error("an expired session still resolves");
    expect(result.value.snapshot.getState()).toEqual({
      id: "pay_123",
      state: "expired",
      payment: { id: "pay_123", status: "expired", amount: 0, kind: "payment" },
      paymentMethods: [],
      savedPaymentMethods: [],
    });
    result.value.destroy();
  });

  it("returns the OpError for an unexpected backend response", async () => {
    const { config } = engineConfig(() => json(400, "nonsense"));
    const result = await createSessionEngine(config);
    if (result.ok) throw new Error("expected a failure");
    expect(result.error.code).toBe("api_unexpected_response");
    expect(result.error.requestId).toBe("req-1");
  });

  it("throws IntegrationError when the backend rejects the publishable key", async () => {
    const { config } = engineConfig(() => json(401, { error: { code: "IR_01" } }));
    await expect(createSessionEngine(config)).rejects.toMatchObject({
      name: "IntegrationError",
      code: "invalid_publishable_key",
    });
    await expect(createSessionEngine(config)).rejects.toBeInstanceOf(IntegrationError);
  });

  describe("confirm with a next action", () => {
    const card = markSensitive<SecureParts>({
      cardNumber: "4242424242424242", // gitleaks:allow
      cardExpiry: { month: "12", year: "30" },
      cardCvc: "123",
    });
    const secureInput = { collect: () => Promise.resolve(ok(card)) };
    const listWithReturnUrl = listBody({ return_url: "https://merchant.test/return" });
    const actionBody = (nextAction: object): unknown => ({
      payment_id: "pay_123",
      status: "requires_customer_action",
      amount: 1000,
      currency: "USD",
      next_action: nextAction,
    });

    it("hands the host the config, and cancels a waiting DDC when destroyed", async () => {
      let ddcUrl: string | undefined;
      const host: NextActionHost = {
        navigate: () => Promise.resolve({ accepted: true }),
        runDdc: (url, { signal }) => {
          ddcUrl = url;
          return new Promise((resolve) => {
            signal.addEventListener("abort", () => {
              resolve({ kind: "aborted" });
            });
          });
        },
        runThreeDsMethod: () => Promise.resolve({ kind: "timeout" }),
        runAuthorize: () => Promise.resolve({ kind: "timeout" }),
      };
      const { config } = engineConfig(
        (request) =>
          request.method === "GET"
            ? json(200, listWithReturnUrl)
            : json(
                200,
                actionBody({ type: "invoke_ddc", ddc_data: { iframe_url: "https://ddc.test/f" } }),
              ),
        { secureInput },
        host,
      );
      const result = await createSessionEngine(config);
      if (!result.ok) throw new Error("expected the engine to load");

      const pending = result.value.confirm();
      await vi.waitFor(() => {
        expect(ddcUrl).toBe("https://ddc.test/f");
      });
      result.value.destroy();

      await expect(pending).resolves.toMatchObject({
        status: "failed",
        error: { code: "authentication_cancelled" },
      });
    });

    it("rejects a redirect to the configured sdkOrigin", async () => {
      const navigated: string[] = [];
      const host: NextActionHost = {
        navigate: (url) => {
          navigated.push(url);
          return Promise.resolve({ accepted: true });
        },
        runDdc: () => Promise.resolve({ kind: "timeout" }),
        runThreeDsMethod: () => Promise.resolve({ kind: "timeout" }),
        runAuthorize: () => Promise.resolve({ kind: "timeout" }),
      };
      const { config } = engineConfig(
        (request) =>
          request.method === "GET"
            ? json(200, listWithReturnUrl)
            : json(
                200,
                actionBody({ type: "redirect_to_url", redirect_to_url: "https://sdk.test/x" }),
              ),
        { secureInput, sdkOrigin: "https://sdk.test" },
        host,
      );
      const result = await createSessionEngine(config);
      if (!result.ok) throw new Error("expected the engine to load");

      await expect(result.value.confirm()).resolves.toMatchObject({
        status: "failed",
        error: { code: "next_action_unsupported" },
      });
      expect(navigated).toEqual([]);
      result.value.destroy();
    });
  });
});
