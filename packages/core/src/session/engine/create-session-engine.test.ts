// Tests for createSessionEngine's load and error paths.
import { describe, expect, it, vi } from "vitest";

import { SensitiveIntentPrefill } from "../../api/readers/intent-prefill.js";
import { SDK_CONFIG_BODY } from "../../api/readers/sdk-config.fixtures.js";
import { sdkAuthorization } from "../../api/readers/v2/session.fixtures.js";
import { IntegrationError } from "../../errors/integration-error.js";
import { markSensitive } from "../../lib/brand.js";
import { ok } from "../../lib/result.js";
import type { HttpRequest, HttpResponse } from "../../ports/http.js";
import type { NextActionHost } from "../../ports/next-action-host.js";
import type { Logger } from "../../telemetry/logger.js";
import type { CardParts } from "../../ports/secure-input.js";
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

const isSdkConfigRequest = (request: HttpRequest): boolean =>
  request.url.includes("/v1/sdk/configs/");

// Most tests do not care about E2: it answers with the small fake config..
type SdkConfigResponder = (request: HttpRequest) => HttpResponse | Promise<HttpResponse>;

function engineConfig(
  respond: (request: HttpRequest) => HttpResponse,
  extra: Partial<SessionEngineConfig> = {},
  host: NextActionHost = idleHost,
  respondSdkConfig: SdkConfigResponder = () => json(200, SDK_CONFIG_BODY),
): {
  config: SessionEngineConfig;
  // E1 and the other non-E2 requests; E2 is routed by path to `sdkConfigRequests`.
  requests: HttpRequest[];
  sdkConfigRequests: HttpRequest[];
} {
  const requests: HttpRequest[] = [];
  const sdkConfigRequests: HttpRequest[] = [];
  const config: SessionEngineConfig = {
    publishableKey: "pk_snd_123",
    credential: { clientSecret: "pay_123_secret_abc" }, // gitleaks:allow
    apiBaseUrl: "https://api.example.test",
    locale: "en",
    client: { version: "0.0.0", source: "hyperswitch-web", platform: "web" },
    ports: {
      http: {
        send: (request) => {
          if (isSdkConfigRequest(request)) {
            sdkConfigRequests.push(request);
            return Promise.resolve(respondSdkConfig(request));
          }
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
    // Not about enforcement: the recorded config would otherwise require billing fields.
    logger: noopLogger,
    ...extra,
  };
  return { config, requests, sdkConfigRequests };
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
    // The controller reads the kind the reader gave each method; the host link strips it.
    expect(snapshot.paymentMethods[0]?.kind).toBe("card");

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

  it("reports the mandate and guest flags of the intent for the payment frame", async () => {
    const plain = await createSessionEngine(engineConfig(() => json(200, listBody())).config);
    const mandate = await createSessionEngine(
      engineConfig(() =>
        json(200, listBody({ payment_type: "setup_mandate", is_guest_customer: true })),
      ).config,
    );
    if (!plain.ok || !mandate.ok) throw new Error("expected the engines to load");
    expect(plain.value.consentIntent()).toEqual({ hasMandate: false, isGuest: false });
    expect(mandate.value.consentIntent()).toEqual({ hasMandate: true, isGuest: true });
    plain.value.destroy();
    mandate.value.destroy();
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

  describe("session logs", () => {
    const recordingLogger = (): { logger: Logger; calls: unknown[][] } => {
      const calls: unknown[][] = [];
      return {
        calls,
        logger: { ...noopLogger, log: (...args: unknown[]) => void calls.push(args) },
      };
    };
    // E2's own records are checked in the sdk config tests.
    const sessionCalls = (calls: unknown[][]): unknown[][] =>
      calls.filter(([name]) => !String(name).startsWith("forms."));

    it("logs session.ready with the method counts and the load duration", async () => {
      const { logger, calls } = recordingLogger();
      const { config } = engineConfig(() => json(200, listBody()), { logger });
      const result = await createSessionEngine(config);
      if (!result.ok) throw new Error("expected the engine to load");
      expect(sessionCalls(calls)).toEqual([
        [
          "session.ready",
          {
            "openpurchase.payment_method.count": 1,
            "openpurchase.saved_method.count": 0,
            duration_ms: 0,
          },
        ],
      ]);
      result.value.destroy();
    });

    it("logs session.expired with the backend reason when the load says IR_08", async () => {
      const { logger, calls } = recordingLogger();
      const { config } = engineConfig(() => json(400, { error: { code: "IR_08" } }), { logger });
      const result = await createSessionEngine(config);
      if (!result.ok) throw new Error("an expired session still resolves");
      expect(sessionCalls(calls)).toEqual([["session.expired", { reason: "backend" }, "WARN"]]);
      result.value.destroy();
    });
  });

  describe("refresh", () => {
    async function readyEngine(
      respond: (request: HttpRequest) => HttpResponse,
      logger: Logger = noopLogger,
    ): ReturnType<typeof createSessionEngine> {
      const { config } = engineConfig(respond, { logger });
      return createSessionEngine(config);
    }

    it("replaces the lists and keeps the state", async () => {
      let body: unknown = listBody();
      const result = await readyEngine(() => json(200, body));
      if (!result.ok) throw new Error("expected the engine to load");
      body = listBody({ amount: 2500 });
      await expect(result.value.refresh()).resolves.toEqual({});
      const snapshot = result.value.snapshot.getState();
      expect(snapshot.state).toBe("ready");
      expect(snapshot.payment.amount).toBe(2500);
      result.value.destroy();
    });

    it("expires the session and logs the backend reason when the backend says IR_08 during a refresh", async () => {
      const calls: unknown[][] = [];
      const logger: Logger = {
        ...noopLogger,
        log: (...args: unknown[]) => {
          if (!String(args[0]).startsWith("forms.")) calls.push(args);
        },
      };
      let isExpiredResponse = false;
      const result = await readyEngine(
        () => (isExpiredResponse ? json(400, { error: { code: "IR_08" } }) : json(200, listBody())),
        logger,
      );
      if (!result.ok) throw new Error("expected the engine to load");
      isExpiredResponse = true;
      const outcome = await result.value.refresh();
      expect(outcome.error?.code).toBe("session_expired");
      expect(result.value.snapshot.getState().state).toBe("expired");
      expect(calls.slice(1)).toEqual([
        ["session.expired", { reason: "backend" }, "WARN"],
        [
          "session.state.changed",
          { "openpurchase.session.from": "ready", "openpurchase.session.to": "expired" },
        ],
      ]);
      await expect(result.value.refresh()).resolves.toMatchObject({
        error: { code: "session_expired" },
      });
      result.value.destroy();
    });

    it("keeps the old list and returns the error for an unexpected response", async () => {
      let isBroken = false;
      const result = await readyEngine(() =>
        isBroken ? json(400, "nonsense") : json(200, listBody()),
      );
      if (!result.ok) throw new Error("expected the engine to load");
      isBroken = true;
      const outcome = await result.value.refresh();
      expect(outcome.error?.code).toBe("api_unexpected_response");
      expect(result.value.snapshot.getState().paymentMethods).toHaveLength(1);
      result.value.destroy();
    });

    it("throws IntegrationError when the backend rejects the key", async () => {
      let isKeyRejected = false;
      const result = await readyEngine(() =>
        isKeyRejected ? json(401, { error: { code: "IR_01" } }) : json(200, listBody()),
      );
      if (!result.ok) throw new Error("expected the engine to load");
      isKeyRejected = true;
      await expect(result.value.refresh()).rejects.toMatchObject({
        code: "invalid_publishable_key",
      });
      result.value.destroy();
    });

    it("returns session_completed for a completed session and throws once destroyed", async () => {
      const result = await readyEngine(() => json(200, listBody({ status: "succeeded" })));
      if (!result.ok) throw new Error("expected the engine to load");
      await expect(result.value.refresh()).resolves.toMatchObject({
        error: { code: "session_completed" },
      });
      result.value.destroy();
      await expect(result.value.refresh()).rejects.toMatchObject({ code: "session_destroyed" });
    });
  });

  describe("handleNextAction", () => {
    const pendingList = listBody({
      status: "requires_customer_action",
      return_url: "https://merchant.test/return",
    });
    const redirectBody = {
      payment_id: "pay_123",
      status: "requires_customer_action",
      amount: 1000,
      currency: "USD",
      next_action: { type: "redirect_to_url", redirect_to_url: "https://bank.test/3ds" },
    };

    it("opens a payment that needs the customer, reads it once and holds the single flight", async () => {
      const navigated: string[] = [];
      const host: NextActionHost = {
        ...idleHost,
        navigate: (url) => {
          navigated.push(url);
          return Promise.resolve({ accepted: true });
        },
      };
      const { config, requests } = engineConfig(
        (request) =>
          request.url.includes("/client?") ? json(200, pendingList) : json(200, redirectBody),
        {},
        host,
      );
      const result = await createSessionEngine(config);
      if (!result.ok) throw new Error("expected the engine to load");
      const engine = result.value;
      expect(engine.snapshot.getState()).toMatchObject({
        state: "ready",
        payment: { status: "requires_customer_action" },
      });

      const pending = engine.handleNextAction();
      await vi.waitFor(() => {
        expect(navigated).toEqual(["https://bank.test/3ds"]);
      });
      expect(engine.snapshot.getState().state).toBe("busy");
      await expect(engine.handleNextAction()).rejects.toMatchObject({ code: "flow_in_progress" });
      await expect(engine.confirm()).rejects.toMatchObject({ code: "flow_in_progress" });

      const reads = requests.filter((request) => !request.url.includes("/client?"));
      expect(reads.map((request) => request.method)).toEqual(["GET"]);
      expect(reads[0]?.url).toContain("/payments/pay_123?");
      expect(reads[0]?.url).toContain("force_sync=false");

      engine.destroy();
      await expect(pending).resolves.toMatchObject({
        status: "failed",
        error: { code: "authentication_cancelled" },
      });
    });

    it("reads a payment that is processing after a confirm and resolves it without an action", async () => {
      const { config } = engineConfig((request) =>
        request.url.includes("/client?")
          ? json(200, listBody({ status: "processing" }))
          : json(200, {
              payment_id: "pay_123",
              status: "processing",
              amount: 1000,
              currency: "USD",
            }),
      );
      const result = await createSessionEngine(config);
      if (!result.ok) throw new Error("expected the engine to load");
      await expect(result.value.handleNextAction()).resolves.toMatchObject({
        status: "processing",
      });
      result.value.destroy();
    });

    it("throws session_destroyed once destroyed", async () => {
      const { config } = engineConfig(() => json(200, pendingList));
      const result = await createSessionEngine(config);
      if (!result.ok) throw new Error("expected the engine to load");
      result.value.destroy();
      await expect(result.value.handleNextAction()).rejects.toMatchObject({
        code: "session_destroyed",
      });
    });
  });

  describe("confirm with a next action", () => {
    const card = markSensitive<CardParts>({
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

describe("what the engine hands on to its parts", () => {
  const card = markSensitive<CardParts>({
    cardNumber: "4242424242424242", // gitleaks:allow
    cardExpiry: { month: "12", year: "30" },
    cardCvc: "123",
  });
  const secureInput = { collect: () => Promise.resolve(ok(card)) };
  const list = listBody({ return_url: "https://merchant.test/return" });
  const redirected = (url: string, over: object = {}) => ({
    payment_id: "pay_123",
    status: "requires_customer_action",
    amount: 1000,
    currency: "USD",
    next_action: { type: "redirect_to_url", redirect_to_url: url },
    ...over,
  });
  const loaded = async (...args: Parameters<typeof engineConfig>) => {
    const { config } = engineConfig(...args);
    const result = await createSessionEngine(config);
    if (!result.ok) throw new Error("expected the engine to load");
    return result.value;
  };

  it("checks an SDK authorization against its own publishable key", async () => {
    const token = sdkAuthorization({
      profile_id: "pro_1",
      publishable_key: "pk_snd_own",
      client_secret: "pay_123_secret_abc", // gitleaks:allow
    });
    const engine = await loaded(() => json(200, listBody()), {
      publishableKey: "pk_snd_own",
      credential: { sdkAuthorization: token },
    });
    expect(engine.snapshot.getState().state).toBe("ready");
    engine.destroy();
  });

  it("names the credential's payment in the snapshot of a session that was already expired", async () => {
    const engine = await loaded(() => json(400, { error: { code: "IR_08" } }), {
      credential: { clientSecret: "pay_999_secret_abc" }, // gitleaks:allow
    });
    expect(engine.snapshot.getState()).toEqual({
      id: "pay_999",
      state: "expired",
      payment: { id: "pay_999", status: "expired", amount: 0, kind: "payment" },
      paymentMethods: [],
      savedPaymentMethods: [],
    });
    engine.destroy();
  });

  it("logs how long the load took", async () => {
    const logs: unknown[][] = [];
    const time = { now: 1_000 };
    const engine = await loaded(
      () => {
        time.now += 250;
        return json(200, listBody());
      },
      {
        logger: { ...noopLogger, log: (...args: unknown[]) => void logs.push(args) },
        ports: {
          ...engineConfig(() => json(200, listBody())).config.ports,
          http: {
            send: (request) => {
              if (!isSdkConfigRequest(request)) time.now += 250;
              return Promise.resolve(
                json(200, isSdkConfigRequest(request) ? SDK_CONFIG_BODY : listBody()),
              );
            },
          },
          clock: { now: () => time.now, setTimeout: () => 0, clearTimeout: () => undefined },
        },
      },
    );
    expect(logs.find(([name]) => name === "session.ready")?.[1]).toMatchObject({
      duration_ms: 250,
    });
    engine.destroy();
  });

  it("drops the intent's prefill at once for a payment that already ended", async () => {
    const clear = vi.spyOn(SensitiveIntentPrefill.prototype, "clear");
    const engine = await loaded(() => json(200, listBody({ status: "succeeded" })));
    expect(engine.snapshot.getState().state).toBe("completed");
    expect(clear).toHaveBeenCalled();
    clear.mockRestore();
    engine.destroy();
  });

  it("drops the intent's prefill when a refresh finds the session expired", async () => {
    let isExpired = false;
    const engine = await loaded(() =>
      isExpired ? json(400, { error: { code: "IR_08" } }) : json(200, listBody()),
    );
    const clear = vi.spyOn(SensitiveIntentPrefill.prototype, "clear");
    isExpired = true;
    await engine.refresh();
    expect(engine.snapshot.getState().state).toBe("expired");
    expect(clear).toHaveBeenCalled();
    clear.mockRestore();
    engine.destroy();
  });

  it("shows a frame redirect on the presenter, trusting messages from the API's origin only", async () => {
    const views: unknown[] = [];
    const framed = redirected("https://psp.test/pay", { is_iframe_redirection_enabled: true });
    const respond = (request: HttpRequest): HttpResponse =>
      json(200, request.method === "GET" ? list : framed);
    const engine = await loaded(respond, {
      secureInput,
      ports: {
        ...engineConfig(respond).config.ports,
        presenter: {
          present: (view) => {
            views.push(view);
            return new Promise(() => undefined);
          },
        },
      },
    });
    const pending = engine.confirm();
    await vi.waitFor(() => {
      expect(views).toEqual([
        {
          type: "redirect",
          url: "https://psp.test/pay",
          target: "frame",
          messageOrigins: ["https://api.example.test"],
        },
      ]);
    });
    engine.destroy();
    await expect(pending).resolves.toMatchObject({
      error: { code: "authentication_cancelled" },
    });
  });

  it("navigates to http://localhost only when the config allows local http", async () => {
    const navigated: string[] = [];
    const host: NextActionHost = {
      ...idleHost,
      navigate: (url) => {
        navigated.push(url);
        return Promise.resolve({ accepted: false });
      },
    };
    const respond = (request: HttpRequest): HttpResponse =>
      json(200, request.method === "GET" ? list : redirected("http://localhost:3000/pay"));
    for (const canUseLocalHttp of [false, true]) {
      const engine = await loaded(respond, { secureInput, canUseLocalHttp }, host);
      await engine.confirm();
      engine.destroy();
    }
    expect(navigated).toEqual(["http://localhost:3000/pay"]);
  });
});
