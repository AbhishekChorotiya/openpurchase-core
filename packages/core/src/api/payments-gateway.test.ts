// Tests for the 3DS gateway calls: E6, E7 and E8 endpoints, bodies, secrets and retry rules.
import { describe, expect, it } from "vitest";

import type { HttpRequest, HttpResponse } from "../ports/http.js";
import { parseCredential } from "./credential.js";
import { createV1Gateway, type PaymentsGateway } from "./payments-gateway.js";
import type { ContractIssue } from "./readers/tolerant.js";

const CLIENT_SECRET = "pay_123_secret_abc"; // gitleaks:allow

const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

function gatewayFor(
  respond: (request: HttpRequest) => HttpResponse,
  credentialInput: { clientSecret: string } = { clientSecret: CLIENT_SECRET },
): { gateway: PaymentsGateway; requests: HttpRequest[]; issues: ContractIssue[] } {
  const requests: HttpRequest[] = [];
  const issues: ContractIssue[] = [];
  let now = 0;
  const gateway = createV1Gateway({
    baseUrl: "https://api.example.test",
    publishableKey: "pk_snd_123",
    credential: parseCredential(credentialInput, { publishableKey: "pk_snd_123" }),
    client: { version: "0.0.0", source: "hyperswitch-web", platform: "web", locale: "en" },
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
  });
  return { gateway, requests, issues };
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
      "confirmCard",
      (gateway, signal) =>
        gateway.confirmCard(
          {
            method: {
              kind: "savedCard",
              paymentToken: "tok_1",
              paymentMethodType: undefined,
              cvc: undefined,
            },
            returnUrl: undefined,
            browserInfo,
            intent: { paymentType: undefined, hasMandatePayment: false, isGuest: false },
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
