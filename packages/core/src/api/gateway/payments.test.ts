// Tests for the 3DS gateway calls: E6, E7 and E8 endpoints, bodies, secrets and retry rules.
import { describe, expect, it } from "vitest";

import type { HttpRequest, HttpResponse } from "../../ports/http.js";
import { SealedValue } from "../../forms/sealed.js";
import { parseCredential } from "../credential.js";
import { createV1Gateway, type PaymentsGateway } from "./payments.js";
import sessionTokensSample from "../readers/session-tokens/session-tokens.fixtures.json" with { type: "json" };
import type { WriteDrops } from "../requests/confirm/contributors/contributor.js";
import type { ContractIssue } from "../tolerant.js";

const CLIENT_SECRET = "pay_123_secret_abc"; // gitleaks:allow

const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

function gatewayFor(
  respond: (request: HttpRequest) => HttpResponse,
  credentialInput: { clientSecret: string } | { sdkAuthorization: string } = {
    clientSecret: CLIENT_SECRET,
  },
  client: { hostOrigin?: string; browserName?: string } = {},
): {
  gateway: PaymentsGateway;
  requests: HttpRequest[];
  issues: ContractIssue[];
  drops: WriteDrops[];
} {
  const requests: HttpRequest[] = [];
  const issues: ContractIssue[] = [];
  const drops: WriteDrops[] = [];
  let now = 0;
  const gateway = createV1Gateway({
    baseUrl: "https://api.example.test",
    publishableKey: "pk_snd_123",
    credential: parseCredential(credentialInput, { publishableKey: "pk_snd_123" }),
    client: {
      version: "0.0.0",
      source: "hyperswitch-web",
      platform: "web",
      locale: "en",
      ...client,
    },
    ports: {
      http: {
        send: (request) => {
          requests.push(request);
          return Promise.resolve(respond(request));
        },
      },
      // Retries wait on timers that never fire here, so a retried call would hang the test.
      clock: { now: () => now++, setTimeout: () => 0, clearTimeout: () => undefined },
    },
    nextId: () => "req-1",
    messages: (code) => code,
    reportContract: (issue) => issues.push(issue),
    reportDrops: (reported) => drops.push(reported),
  });
  return { gateway, requests, issues, drops };
}

describe("authenticate3ds (E6)", () => {
  it("posts to the fixed endpoint with the client secret in the body", async () => {
    const { gateway, requests } = gatewayFor(() =>
      json(200, { trans_status: "C", acs_url: "https://acs.test/c", challenge_request: "creq" }),
    );
    const result = await gateway.authenticate3ds({ methodIndicator: "Y" });

    expect(result).toEqual({
      ok: true,
      value: {
        transStatus: "C",
        challenge: { acsUrl: "https://acs.test/c", request: "creq", fieldName: "creq" },
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "POST",
      url: "https://api.example.test/payments/pay_123/3ds/authentication",
    });
    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({
      device_channel: "BRW",
      threeds_method_comp_ind: "Y",
      client_secret: CLIENT_SECRET,
    });
  });

  it("is not retried after a 5xx or a malformed answer", async () => {
    const failing = gatewayFor(() => json(503, {}));
    const result = await failing.gateway.authenticate3ds({ methodIndicator: "N" });
    expect(result).toMatchObject({
      ok: false,
      error: { kind: "error", error: { isRetryable: true } },
    });
    expect(failing.requests).toHaveLength(1);

    const malformed = gatewayFor(() => json(200, { nope: true }));
    expect(await malformed.gateway.authenticate3ds({ methodIndicator: "U" })).toMatchObject({
      ok: false,
      error: { error: { code: "api_unexpected_response" } },
    });
    expect(malformed.issues).toEqual([
      { kind: "schema_mismatch", endpoint: "threeDsAuthentication", path: "trans_status" },
    ]);
  });
});

describe("completeAuthorize (E7)", () => {
  it("posts the indicator and returns the payment", async () => {
    const { gateway, requests } = gatewayFor(() =>
      json(200, { payment_id: "pay_123", status: "succeeded", amount: 5, currency: "USD" }),
    );
    expect(await gateway.completeAuthorize({ methodIndicator: "U" })).toMatchObject({
      ok: true,
      value: { status: "succeeded" },
    });
    expect(requests[0]).toMatchObject({
      method: "POST",
      url: "https://api.example.test/payments/pay_123/complete_authorize",
    });
    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({
      threeds_method_comp_ind: "U",
      client_secret: CLIENT_SECRET,
    });
  });

  it("is not retried after a 5xx", async () => {
    const { gateway, requests } = gatewayFor(() => json(500, {}));
    expect(await gateway.completeAuthorize({ methodIndicator: "Y" })).toMatchObject({ ok: false });
    expect(requests).toHaveLength(1);
  });
});

describe("pollStatus (E8)", () => {
  it("gets /poll/status/{poll_id} without the client secret", async () => {
    const { gateway, requests } = gatewayFor(() =>
      json(200, { poll_id: "poll 1", status: "completed" }),
    );
    expect(await gateway.pollStatus({ pollId: "poll 1" })).toEqual({
      ok: true,
      value: "completed",
    });
    expect(requests[0]).toMatchObject({
      method: "GET",
      url: "https://api.example.test/poll/status/poll%201",
    });
    expect(requests[0]?.url).not.toContain("client_secret");
    expect(requests[0]?.headers["api-key"]).toBe("pk_snd_123");
  });

  it("keeps the client secret on the endpoints that need it", async () => {
    const { gateway, requests } = gatewayFor(() =>
      json(200, { payment_id: "pay_123", status: "processing", amount: 5, currency: "USD" }),
    );
    await gateway.retrievePayment({ forceSync: true });
    expect(requests[0]?.url).toContain(`client_secret=${CLIENT_SECRET}`);
  });

  it("retrieves once, without the GET retries, for a single attempt", async () => {
    const { gateway, requests } = gatewayFor(() => json(500, {}));
    await gateway.retrievePayment({ forceSync: false, isSingleAttempt: true });
    expect(requests).toHaveLength(1);
  });
});

describe("confirmPayment (E4)", () => {
  const input = {
    method: {
      kind: "savedCard",
      paymentToken: "tok_1",
      paymentMethodType: undefined,
      cvc: undefined,
    },
    returnUrl: undefined,
    browserInfo: {
      userAgent: "ua",
      language: "en",
      colorDepth: 24,
      screenHeight: 1,
      screenWidth: 1,
      timeZone: 0,
    },
    intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
    saveConsent: { isChecked: false, saveSupport: "no" },
  } as const;

  it("reports what the form writes dropped from the body, as counts", async () => {
    const { gateway, drops } = gatewayFor(() => json(500, {}));
    await gateway.confirmPayment({
      ...input,
      form: [{ path: ["amount"], kind: "text", value: new SealedValue("1") }],
    });
    expect(drops).toEqual([{ policy: 1, outsideMethod: 0, blank: 0, clash: 0 }]);
  });

  it("reports nothing when nothing was dropped", async () => {
    const { gateway, drops } = gatewayFor(() => json(500, {}));
    await gateway.confirmPayment(input);
    expect(drops).toEqual([]);
  });
});

describe("loadSdkConfig (E2)", () => {
  const config = {
    raw_configs: { contexts: [], overrides: {}, default_configs: {} },
    account_config: { profile: { vaulting_action: "skip" } },
  };

  it("gets the platform path with the client secret in the query", async () => {
    const { gateway, requests } = gatewayFor(() => json(200, config));
    const result = await gateway.loadSdkConfig();

    expect(result).toMatchObject({ ok: true, value: { vaultingAction: "skip" } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "GET",
      url: `https://api.example.test/v1/sdk/configs/web/sdk_config.json?client_secret=${CLIENT_SECRET}`,
    });
    expect(requests[0]?.headers["api-key"]).toBe("pk_snd_123");
  });

  it("keeps a path suffix of the base URL", async () => {
    const requests: HttpRequest[] = [];
    const gateway = createV1Gateway({
      baseUrl: "https://proxy.example.test/hyper/",
      publishableKey: "pk_snd_123",
      credential: parseCredential(
        { clientSecret: CLIENT_SECRET },
        { publishableKey: "pk_snd_123" },
      ),
      client: { version: "0.0.0", source: "hyperswitch-web", platform: "ios", locale: "en" },
      ports: {
        http: {
          send: (request) => {
            requests.push(request);
            return Promise.resolve(json(200, config));
          },
        },
        clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined },
      },
      nextId: () => "req-1",
      messages: (code) => code,
      reportContract: () => undefined,
      reportDrops: () => undefined,
    });
    await gateway.loadSdkConfig();
    expect(
      requests[0]?.url.startsWith("https://proxy.example.test/hyper/v1/sdk/configs/ios/"),
    ).toBe(true);
  });

  it("returns a failure for a body without raw_configs and reports the path only", async () => {
    const { gateway, issues } = gatewayFor(() => json(200, {}));
    expect(await gateway.loadSdkConfig()).toMatchObject({
      ok: false,
      error: { kind: "error", error: { code: "api_unexpected_response" } },
    });
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "sdkConfig", path: "raw_configs" },
    ]);
  });
});

describe("abort signal", () => {
  // An http port whose requests stay open until their signal aborts.
  function hangingGateway(): { gateway: PaymentsGateway; signals: AbortSignal[] } {
    const signals: AbortSignal[] = [];
    const gateway = createV1Gateway({
      baseUrl: "https://api.example.test",
      publishableKey: "pk_snd_123",
      credential: parseCredential(
        { clientSecret: CLIENT_SECRET },
        { publishableKey: "pk_snd_123" },
      ),
      client: { version: "0.0.0", source: "hyperswitch-web", platform: "web", locale: "en" },
      ports: {
        http: {
          send: (request) =>
            new Promise<HttpResponse>((resolve, reject) => {
              const { signal } = request;
              if (signal === undefined) return;
              signals.push(signal);
              signal.addEventListener("abort", () => {
                reject(new Error("aborted"));
              });
            }),
        },
        clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined },
      },
      nextId: () => "req-1",
      messages: (code) => code,
      reportContract: () => undefined,
      reportDrops: () => undefined,
    });
    return { gateway, signals };
  }

  const browserInfo = {
    userAgent: "ua",
    language: "en",
    colorDepth: 24,
    screenHeight: 1,
    screenWidth: 1,
    timeZone: 0,
  };

  const calls: readonly [
    string,
    (gateway: PaymentsGateway, signal: AbortSignal) => Promise<unknown>,
  ][] = [
    ["loadPaymentMethodList", (gateway, signal) => gateway.loadPaymentMethodList({ signal })],
    [
      "confirmPayment",
      (gateway, signal) =>
        gateway.confirmPayment(
          {
            method: {
              kind: "savedCard",
              paymentToken: "tok_1",
              paymentMethodType: undefined,
              cvc: undefined,
            },
            returnUrl: undefined,
            browserInfo,
            intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
            saveConsent: { isChecked: false, saveSupport: "no" },
          },
          { signal },
        ),
    ],
    [
      "retrievePayment",
      (gateway, signal) => gateway.retrievePayment({ forceSync: true }, { signal }),
    ],
    [
      "authenticate3ds",
      (gateway, signal) => gateway.authenticate3ds({ methodIndicator: "Y" }, { signal }),
    ],
    [
      "completeAuthorize",
      (gateway, signal) => gateway.completeAuthorize({ methodIndicator: "Y" }, { signal }),
    ],
    ["pollStatus", (gateway, signal) => gateway.pollStatus({ pollId: "poll_1" }, { signal })],
  ];

  it.each(calls)("%s stops its request when the signal aborts", async (name, call) => {
    const { gateway, signals } = hangingGateway();
    const controller = new AbortController();
    const pending = call(gateway, controller.signal);
    expect(signals).toHaveLength(1);
    controller.abort();
    expect(signals[0]?.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({ ok: false });
    // An aborted idempotent call does not go on to a retry.
    expect(signals).toHaveLength(1);
  });
});

// base64 of: publishable_key=pk_snd_123,profile_id=pro_1,client_secret=pay_123_secret_abc,payment_id=pay_123
const SDK_TOKEN =
  "cHVibGlzaGFibGVfa2V5PXBrX3NuZF8xMjMscHJvZmlsZV9pZD1wcm9fMSxjbGllbnRfc2VjcmV0PXBheV8xMjNfc2VjcmV0X2FiYyxwYXltZW50X2lkPXBheV8xMjM=";

describe("loadSessionTokens (E3)", () => {
  it("posts the payment id and wallets with the client secret and the merchant domain", async () => {
    const { gateway, requests } = gatewayFor(() => json(200, sessionTokensSample), undefined, {
      hostOrigin: "https://shop.merchant.test",
      browserName: "Chrome",
    });
    const result = await gateway.loadSessionTokens({ wallets: ["apple_pay", "google_pay"] });

    expect(result.ok && result.value.entries).toHaveLength(3);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "POST",
      url: "https://api.example.test/payments/session_tokens",
    });
    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({
      payment_id: "pay_123",
      wallets: ["apple_pay", "google_pay"],
      client_secret: CLIENT_SECRET,
    });
    expect(requests[0]?.headers).toMatchObject({
      "x-merchant-domain": "shop.merchant.test",
      "x-client-platform": "web",
      "x-browser-name": "Chrome",
      "api-key": "pk_snd_123",
    });
  });

  it("sends an empty wallets list as is", async () => {
    const { gateway, requests } = gatewayFor(() => json(200, sessionTokensSample));
    await gateway.loadSessionTokens({ wallets: [] });
    expect(JSON.parse(requests[0]?.body ?? "")).toMatchObject({ wallets: [] });
  });

  it("sends no client secret with an sdkAuthorization, which goes in the header", async () => {
    const { gateway, requests } = gatewayFor(
      () => json(200, sessionTokensSample),
      { sdkAuthorization: SDK_TOKEN },
      { hostOrigin: "https://merchant.test" },
    );
    await gateway.loadSessionTokens({ wallets: ["paypal"] });
    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({
      payment_id: "pay_123",
      wallets: ["paypal"],
    });
    expect(requests[0]?.headers["Authorization"]).toBe(SDK_TOKEN);
    expect(requests[0]?.headers).not.toHaveProperty("api-key");
  });

  it("leaves the merchant domain out when the origin is unknown or not a hostname", async () => {
    for (const hostOrigin of [undefined, "not a url", "https://[::1]:8443", "file:///tmp/x"]) {
      const { gateway, requests } = gatewayFor(
        () => json(200, sessionTokensSample),
        undefined,
        hostOrigin === undefined ? {} : { hostOrigin },
      );
      await gateway.loadSessionTokens({ wallets: [] });
      expect(requests[0]?.headers).not.toHaveProperty("x-merchant-domain");
    }
  });

  it("is not retried after a 5xx or a malformed answer", async () => {
    const failing = gatewayFor(() => json(503, {}));
    expect(await failing.gateway.loadSessionTokens({ wallets: [] })).toMatchObject({
      ok: false,
      error: { kind: "error", error: { isRetryable: true } },
    });
    expect(failing.requests).toHaveLength(1);

    const malformed = gatewayFor(() => json(200, { payment_id: "pay_123" }));
    expect(await malformed.gateway.loadSessionTokens({ wallets: [] })).toMatchObject({
      ok: false,
      error: { kind: "error", error: { code: "api_unexpected_response" } },
    });
    expect(malformed.requests).toHaveLength(1);
    expect(malformed.issues).toEqual([
      { kind: "schema_mismatch", endpoint: "sessionTokens", path: "session_token" },
    ]);
  });

  it("maps the backend's refusal for a finished payment to a failure", async () => {
    const { gateway, requests } = gatewayFor(() =>
      json(400, {
        error: { type: "invalid_request", message: "no tokens", code: "IR_16" },
      }),
    );
    const result = await gateway.loadSessionTokens({ wallets: [] });
    expect(result.ok).toBe(false);
    expect(requests).toHaveLength(1);
  });
});

describe("postSessionTokens (E9)", () => {
  const response = {
    payment_id: "pay_123",
    status: "requires_confirmation",
    next_action: {
      type: "invoke_sdk_client",
      next_action_data: { next_action: "confirm", order_id: "ORDER-1" },
    },
  };

  it("posts to the payment path with the wallet type and the merchant domain", async () => {
    const { gateway, requests } = gatewayFor(() => json(200, response), undefined, {
      hostOrigin: "https://merchant.test",
    });
    const result = await gateway.postSessionTokens({ wallet: "paypal" });

    expect(result).toEqual({
      ok: true,
      value: { status: "requires_confirmation", orderId: "ORDER-1" },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "POST",
      url: "https://api.example.test/payments/pay_123/post_session_tokens",
    });
    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({
      payment_method_type: "paypal",
      payment_method: "wallet",
      client_secret: CLIENT_SECRET,
    });
    expect(requests[0]?.headers).toMatchObject({
      "x-merchant-domain": "merchant.test",
      "x-client-platform": "web",
    });
  });

  it("is not retried after a 5xx", async () => {
    const failing = gatewayFor(() => json(502, {}));
    expect(await failing.gateway.postSessionTokens({ wallet: "paypal" })).toMatchObject({
      ok: false,
    });
    expect(failing.requests).toHaveLength(1);
  });
});
