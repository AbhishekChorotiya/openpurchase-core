// Tests for E2 in the session engine: started with E1, never awaited, never an error for the merchant.
import { describe, expect, it, vi } from "vitest";

import { markSensitive } from "../lib/sensitive.js";
import { ok } from "../lib/result.js";
import type { ClockPort } from "../ports/clock.js";
import type { HttpRequest, HttpResponse } from "../ports/http.js";
import type { Logger } from "../telemetry/logger.js";
import { createSessionEngine, type SessionEngineConfig } from "./create-session-engine.js";
import type { SecureParts } from "./providers/secure-input.js";
import { FAKE_CONNECTORS, FAKE_IDS, SDK_CONFIG_BODY } from "./sdk-config-fixture.js";

const CLIENT_SECRET = "pay_123_secret_abc"; // gitleaks:allow
// Same payment id as CLIENT_SECRET; the token carries `payment_id`, `client_secret`, `profile_id`, `publishable_key`.
const TOKEN_WITH_PAYMENT_ID =
  "cGF5bWVudF9pZD1wYXlfMSxjbGllbnRfc2VjcmV0PXBheV8xX3NlY3JldF9hYmMscHJvZmlsZV9pZD1wcl8xLHB1Ymxpc2hhYmxlX2tleT1wa19zbmRfMTIz"; // gitleaks:allow
const TOKEN_WITHOUT_PAYMENT_ID =
  "Y2xpZW50X3NlY3JldD1wYXlfNzdfc2VjcmV0X2FiYyxwcm9maWxlX2lkPXByXzEscHVibGlzaGFibGVfa2V5PXBrX3NuZF8xMjM="; // gitleaks:allow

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

const isE2 = (request: HttpRequest): boolean => request.url.includes("/v1/sdk/configs/");

interface Deferred {
  readonly promise: Promise<HttpResponse>;
  resolve(response: HttpResponse): void;
}

function deferred(): Deferred {
  let resolve!: (response: HttpResponse) => void;
  const promise = new Promise<HttpResponse>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type Answer = HttpResponse | Promise<HttpResponse> | "network-error";

interface Options {
  readonly e1?: Answer | ((request: HttpRequest) => Answer);
  readonly e2?: Answer;
  readonly credential?: SessionEngineConfig["credential"];
}

function setup(options: Options = {}) {
  const requests: HttpRequest[] = [];
  const e2Requests: HttpRequest[] = [];
  const records: { name: string; attributes: unknown }[] = [];
  const logger: Logger = {
    log: (name, attributes) => {
      records.push({ name, attributes });
    },
    flush: () => undefined,
    destroy: () => undefined,
  };
  const answer = (value: Answer): Promise<HttpResponse> =>
    value === "network-error" ? Promise.reject(new Error("offline")) : Promise.resolve(value);
  // Only the short retry delays fire, so a failing E2 retries and ends; the expiry timer never fires.
  const clock: ClockPort = {
    now: () => 1_700_000_000_000,
    setTimeout: (callback, ms) => {
      // Retry delays and the form engine's E2 wait (1.5 s) fire at once; the expiry and confirm timers never do.
      if (ms <= 1500) callback();
      return 0;
    },
    clearTimeout: () => undefined,
  };
  const config: SessionEngineConfig = {
    publishableKey: "pk_snd_123",
    credential: options.credential ?? { clientSecret: CLIENT_SECRET },
    apiBaseUrl: "https://api.example.test",
    locale: "en",
    client: { version: "0.0.0", source: "hyperswitch-web", platform: "web" },
    ports: {
      http: {
        send: (request) => {
          if (isE2(request)) {
            e2Requests.push(request);
            return answer(options.e2 ?? json(200, SDK_CONFIG_BODY));
          }
          requests.push(request);
          const e1 = options.e1 ?? json(200, listBody());
          return answer(typeof e1 === "function" ? e1(request) : e1);
        },
      },
      clock,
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
      host: {
        navigate: () => Promise.resolve({ accepted: false }),
        runDdc: () => Promise.resolve({ kind: "timeout" }),
        runThreeDsMethod: () => Promise.resolve({ kind: "timeout" }),
        runAuthorize: () => Promise.resolve({ kind: "timeout" }),
      },
    },
    nextId: () => "req-1",
    // Not about enforcement: the recorded config would otherwise require billing fields.
    enforceRequiredFields: false,
    logger,
  };
  const names = (): string[] => records.map((record) => record.name);
  return { config, requests, e2Requests, records, names };
}

// Lets E2 and its retries settle.
const settle = async (): Promise<void> => {
  await vi.waitFor(() => undefined);
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

async function start(options?: Options) {
  const harness = setup(options);
  const result = await createSessionEngine(harness.config);
  if (!result.ok) throw new Error("expected the engine to load");
  return { ...harness, engine: result.value };
}

describe("E2 in the session engine", () => {
  it("issues E1 and E2 before either answers", async () => {
    const e1 = deferred();
    const e2 = deferred();
    const harness = setup({ e1: e1.promise, e2: e2.promise });
    const pending = createSessionEngine(harness.config);
    await vi.waitFor(() => {
      expect(harness.requests).toHaveLength(1);
      expect(harness.e2Requests).toHaveLength(1);
    });
    e1.resolve(json(200, listBody()));
    e2.resolve(json(200, SDK_CONFIG_BODY));
    const result = await pending;
    expect(result.ok).toBe(true);
    if (result.ok) result.value.destroy();
  });

  it("requests the config with the client secret in the query and the web platform", async () => {
    const { e2Requests, engine } = await start();
    expect(e2Requests).toHaveLength(1);
    expect(e2Requests[0]?.method).toBe("GET");
    expect(e2Requests[0]?.url).toBe(
      `https://api.example.test/v1/sdk/configs/web/sdk_config.json?client_secret=${CLIENT_SECRET}`,
    );
    engine.destroy();
  });

  it("resolves ready while E2 never settles", async () => {
    const { engine } = await start({ e2: new Promise(() => undefined) });
    expect(engine.snapshot.getState().state).toBe("ready");
    expect(engine.sdkConfig()).toEqual({ status: "pending" });
    engine.destroy();
  });

  it("keeps the config when E2 answers and logs counts only", async () => {
    const { engine, records } = await start();
    await settle();
    const state = engine.sdkConfig();
    expect(state.status).toBe("ready");
    const loaded = records.filter((record) => record.name === "forms.config_loaded");
    expect(loaded).toEqual([
      {
        name: "forms.config_loaded",
        attributes: {
          "openpurchase.sdk_config.context_count": SDK_CONFIG_BODY.raw_configs.contexts.length,
          "openpurchase.sdk_config.connector_count": FAKE_CONNECTORS.length,
          "openpurchase.sdk_config.vaulting_action": "skip",
          duration_ms: 0,
        },
      },
    ]);
    engine.destroy();
  });

  it("leaves the snapshot as it is without E2, and the config out of it", async () => {
    const withConfig = await start();
    await settle();
    const without = await start({ e2: json(500, {}) });
    await settle();
    const snapshot = JSON.stringify(withConfig.engine.snapshot.getState());
    expect(snapshot).toBe(JSON.stringify(without.engine.snapshot.getState()));
    for (const secret of ["raw_configs", ...FAKE_CONNECTORS, ...Object.values(FAKE_IDS)]) {
      expect(snapshot).not.toContain(secret);
    }
    withConfig.engine.destroy();
    without.engine.destroy();
  });

  describe("failures are never errors", () => {
    const cases: { name: string; e2: Answer; type: string }[] = [
      { name: "a 500", e2: json(500, {}), type: "internal_error" },
      { name: "a network error", e2: "network-error", type: "network_offline" },
      { name: "a 4xx without a code", e2: json(404, {}), type: "api_unexpected_response" },
      { name: "a body without raw_configs", e2: json(200, {}), type: "api_unexpected_response" },
      {
        name: "a non-JSON body",
        e2: { status: 200, headers: {}, body: "<html>" },
        type: "api_unexpected_response",
      },
      {
        name: "IR_01",
        e2: json(401, { error: { code: "IR_01" } }),
        type: "invalid_publishable_key",
      },
      { name: "IR_08", e2: json(400, { error: { code: "IR_08" } }), type: "session_expired" },
    ];

    it.each(cases)("$name leaves the session ready", async ({ e2, type }) => {
      const { engine, records } = await start({ e2 });
      await settle();
      expect(engine.snapshot.getState().state).toBe("ready");
      expect(engine.sdkConfig()).toEqual({ status: "unavailable", reason: type });
      expect(records).toContainEqual({
        name: "forms.config_unavailable",
        attributes: { "error.type": type },
      });
      engine.destroy();
    });
  });

  it("requests E2 again on refresh (doc 10)", async () => {
    const { engine, e2Requests, requests } = await start();
    await settle();
    await expect(engine.refresh()).resolves.toEqual({});
    await settle();
    expect(requests).toHaveLength(2);
    expect(e2Requests).toHaveLength(2);
    engine.destroy();
  });

  it("does not block confirm for longer than the E2 wait while E2 is pending", async () => {
    const card = markSensitive<SecureParts>({
      cardNumber: "4242424242424242", // gitleaks:allow
      cardExpiry: { month: "12", year: "30" },
      cardCvc: "123",
    });
    const harness = setup({
      e2: new Promise(() => undefined),
      e1: (request) =>
        request.method === "GET"
          ? json(200, listBody())
          : json(200, {
              payment_id: "pay_123",
              status: "succeeded",
              amount: 1000,
              currency: "USD",
            }),
    });
    const result = await createSessionEngine({
      ...harness.config,
      secureInput: { collect: () => Promise.resolve(ok(card)) },
    });
    if (!result.ok) throw new Error("expected the engine to load");
    await expect(result.value.confirm()).resolves.toMatchObject({ status: "succeeded" });
    expect(result.value.sdkConfig()).toEqual({ status: "pending" });
    result.value.destroy();
  });

  describe("tokens", () => {
    it("sends the Authorization header, with no secret in the query, for a token with a payment id", async () => {
      const { engine, e2Requests } = await start({
        credential: { sdkAuthorization: TOKEN_WITH_PAYMENT_ID },
      });
      expect(e2Requests).toHaveLength(1);
      expect(e2Requests[0]?.url).toBe(
        "https://api.example.test/v1/sdk/configs/web/sdk_config.json",
      );
      expect(e2Requests[0]?.headers["Authorization"]).toBeDefined();
      engine.destroy();
    });

    it("makes no request for a token without a payment id", async () => {
      const { engine, e2Requests, records } = await start({
        credential: { sdkAuthorization: TOKEN_WITHOUT_PAYMENT_ID },
      });
      await settle();
      expect(e2Requests).toHaveLength(0);
      expect(engine.snapshot.getState().state).toBe("ready");
      expect(engine.sdkConfig()).toEqual({ status: "unavailable", reason: "no_payment_id" });
      expect(records).toContainEqual({
        name: "forms.config_unavailable",
        attributes: { "error.type": "no_payment_id" },
      });
      engine.destroy();
    });
  });

  describe("dispose", () => {
    it("ignores a late answer after destroy()", async () => {
      const e2 = deferred();
      const { engine, names } = await start({ e2: e2.promise });
      engine.destroy();
      const before = names();
      e2.resolve(json(200, SDK_CONFIG_BODY));
      await settle();
      expect(names()).toEqual(before);
      expect(engine.sdkConfig().status).toBe("unavailable");
    });

    it("ignores a late failure after destroy()", async () => {
      const e2 = deferred();
      const { engine, names } = await start({ e2: e2.promise });
      engine.destroy();
      const before = names();
      e2.resolve(json(400, { error: { code: "IR_08" } }));
      await settle();
      expect(names()).toEqual(before);
    });

    it("drops E2 when E1 fails, without an unhandled rejection", async () => {
      const e2 = deferred();
      const harness = setup({ e1: json(400, "nonsense"), e2: e2.promise });
      const result = await createSessionEngine(harness.config);
      expect(result.ok).toBe(false);
      const before = harness.names();
      e2.resolve(json(200, SDK_CONFIG_BODY));
      await settle();
      expect(harness.names()).toEqual(before);
    });

    it.each([
      { name: "an expired", e1: json(400, { error: { code: "IR_08" } }) },
      { name: "a completed", e1: json(200, listBody({ status: "succeeded" })) },
    ])("drops E2 when the session starts as $name one", async ({ e1 }) => {
      const e2 = deferred();
      const { engine, names } = await start({ e1, e2: e2.promise });
      const before = names();
      e2.resolve(json(200, SDK_CONFIG_BODY));
      await settle();
      expect(names()).toEqual(before);
      expect(engine.sdkConfig().status).toBe("unavailable");
      engine.destroy();
    });
  });

  it("logs no client secret, connector, context id or query string", async () => {
    const harness = setup();
    const result = await createSessionEngine(harness.config);
    if (!result.ok) throw new Error("expected the engine to load");
    await settle();
    await result.value.refresh();
    result.value.destroy();
    const failing = setup({ e2: json(500, {}) });
    const second = await createSessionEngine(failing.config);
    await settle();
    if (second.ok) second.value.destroy();

    const logged = JSON.stringify([...harness.records, ...failing.records]);
    expect(harness.records.map((record) => record.name)).toContain("forms.config_loaded");
    const forbidden = [
      CLIENT_SECRET,
      "client_secret=",
      ...FAKE_CONNECTORS,
      ...Object.values(FAKE_IDS),
    ];
    for (const value of forbidden) expect(logged).not.toContain(value);
  });
});
