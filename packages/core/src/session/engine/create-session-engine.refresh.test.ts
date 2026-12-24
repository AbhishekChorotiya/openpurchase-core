// Tests for the engine's saved methods snapshot and refresh(): list updates, failures, expiry and overlap rules.
import { describe, expect, it, vi } from "vitest";

import type { ClockPort } from "../../ports/clock.js";
import type { HttpRequest, HttpResponse } from "../../ports/http.js";
import type { Logger } from "../../telemetry/logger.js";
import {
  createSessionEngine,
  type SessionEngine,
  type SessionEngineConfig,
} from "./create-session-engine.js";
import { SensitiveIntentPrefill } from "../../api/readers/intent-prefill.js";
import { markSensitive } from "../../lib/brand.js";
import { ok } from "../../lib/result.js";
import type { CardParts } from "../../ports/secure-input.js";

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
// Machine expiry timers show up here with their delays; none ever fires.
const BASE_ENGINE = { publishableKey: "pk_snd_123", apiBaseUrl: "https://api.example.test" };

const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

const savedItem = (token: string, over: Record<string, unknown> = {}) => ({
  payment_token: token,
  payment_method: "card",
  payment_method_type: "credit",
  default_payment_method_set: false,
  requires_cvv: true,
  payment_method_data: {
    card: {
      last4_digits: "4242",
      expiry_month: "12",
      expiry_year: "2030",
      card_network: "Visa",
    },
  },
  ...over,
});

const listBody = (
  saved: readonly unknown[] = [],
  intent: Record<string, unknown> = {},
  methods: readonly unknown[] = [],
) => ({
  payment_methods_enabled: methods,
  customer_payment_methods: saved,
  intent_data: {
    payment_id: "pay_123",
    status: "requires_payment_method",
    amount: 1000,
    ...intent,
  },
});

interface Harness {
  readonly engine: SessionEngine;
  readonly timerDelays: number[];
  readonly logs: { name: string; attributes: unknown }[];
  // Without the E2 requests: those are routed by path and never reach `respond`.
  readonly requests: HttpRequest[];
}

async function start(
  respond: (request: HttpRequest, index: number) => HttpResponse | Promise<HttpResponse>,
  extra: Partial<SessionEngineConfig> = {},
  clock?: ClockPort,
): Promise<Harness> {
  const timerDelays: number[] = [];
  const requests: HttpRequest[] = [];
  const logs: Harness["logs"] = [];
  const logger: Logger = {
    log: (name, attributes) => {
      logs.push({ name, attributes });
    },
    flush: () => undefined,
    destroy: () => undefined,
  };
  const config: SessionEngineConfig = {
    ...BASE_ENGINE,
    credential: { clientSecret: "pay_123_secret_abc" }, // gitleaks:allow
    locale: "en",
    client: { version: "0.0.0", source: "hyperswitch-web", platform: "web" },
    ports: {
      http: {
        send: (request) => {
          // E2 is not what these tests are about: it answers with an empty config.
          if (request.url.includes("/v1/sdk/configs/")) {
            return Promise.resolve(
              json(200, { raw_configs: { contexts: [], overrides: {}, default_configs: {} } }),
            );
          }
          requests.push(request);
          return Promise.resolve(respond(request, requests.length - 1));
        },
      },
      clock: clock ?? {
        now: () => NOW,
        setTimeout: (callback, ms) => {
          timerDelays.push(ms);
          return timerDelays.length;
        },
        clearTimeout: () => undefined,
      },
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
    logger,
    ...extra,
  };
  const result = await createSessionEngine(config);
  if (!result.ok) throw new Error("expected the engine to load");
  return { engine: result.value, timerDelays, logs, requests };
}

// The second GET onward answers with the given bodies, in order.
const sequence =
  (...bodies: (object | HttpResponse)[]) =>
  (request: HttpRequest, index: number): HttpResponse => {
    const body = bodies[Math.min(index, bodies.length - 1)];
    if (body === undefined) throw new Error("no response");
    return "status" in body ? body : json(200, body);
  };

describe("saved payment methods in the engine", () => {
  it("puts the masked saved methods in the snapshot and logs the real count", async () => {
    const { engine, logs } = await start(
      sequence(listBody([savedItem("tok_1"), savedItem("tok_2")])),
    );

    const { savedPaymentMethods } = engine.snapshot.getState();
    expect(savedPaymentMethods.map((method) => method.id)).toEqual(["tok_1", "tok_2"]);
    expect(logs.find((log) => log.name === "session.ready")?.attributes).toMatchObject({
      "openpurchase.saved_method.count": 2,
    });
    engine.destroy();
  });

  it("never logs a token, last4 or name anywhere", async () => {
    const { engine, logs } = await start(sequence(listBody([savedItem("tok_secret_1")])));
    await engine.refresh();
    expect(JSON.stringify(logs)).not.toMatch(/tok_secret_1|4242/);
    engine.destroy();
  });
});

describe("refresh", () => {
  it("replaces the lists, notifies subscribers and keeps the state ready", async () => {
    const { engine } = await start(
      sequence(
        listBody([savedItem("tok_1")]),
        listBody([savedItem("tok_2")], {}, [
          {
            payment_method: "card",
            payment_method_type: "credit",
            customer_acceptance_support: "supported",
          },
        ]),
      ),
    );
    const seen: string[][] = [];
    engine.snapshot.subscribe((state) => {
      seen.push(state.savedPaymentMethods.map((method) => method.id));
    });

    await expect(engine.refresh()).resolves.toEqual({});

    const snapshot = engine.snapshot.getState();
    expect(snapshot.state).toBe("ready");
    expect(snapshot.savedPaymentMethods.map((method) => method.id)).toEqual(["tok_2"]);
    expect(snapshot.paymentMethods).toHaveLength(1);
    expect(seen).toEqual([["tok_2"]]);
    engine.destroy();
  });

  it("logs a throwing subscriber by class name only and still tells the others and finishes the refresh", async () => {
    const { engine, logs } = await start(
      sequence(listBody([savedItem("tok_1")]), listBody([savedItem("tok_2")])),
    );
    const seen: string[] = [];
    engine.snapshot.subscribe(() => {
      throw new RangeError("SENTINEL-secret-detail");
    });
    engine.snapshot.subscribe((state) => {
      seen.push(state.state);
    });

    await expect(engine.refresh()).resolves.toEqual({});

    expect(seen).toEqual(["ready"]);
    const failed = logs.filter((record) => record.name === "exception");
    expect(failed.map((record) => record.attributes)).toEqual([{ "exception.type": "RangeError" }]);
    expect(JSON.stringify(logs)).not.toContain("SENTINEL");
    engine.destroy();
  });

  it("makes a vanished saved id unknown for the next confirm", async () => {
    const secureInput = {
      collect: () => Promise.resolve(ok(markSensitive<CardParts>({ cardCvc: "123" }))),
    };
    const { engine } = await start(sequence(listBody([savedItem("tok_1")]), listBody([])), {
      secureInput,
    });
    await engine.refresh();
    await expect(
      engine.confirm({ paymentMethod: { savedPaymentMethodId: "tok_1" } }),
    ).rejects.toMatchObject({ code: "unknown_payment_method" });
    engine.destroy();
  });

  it("keeps the old list and resolves the error when the refresh fails", async () => {
    const { engine } = await start(
      sequence(
        listBody([savedItem("tok_1")]),
        json(400, { error: { code: "IR_04" } }),
        listBody([]),
      ),
    );
    const before = engine.snapshot.getState();

    const result = await engine.refresh();

    expect(result.error).toMatchObject({ code: "internal_error", isRetryable: false });
    expect(engine.snapshot.getState()).toBe(before);
    expect(engine.snapshot.getState().state).toBe("ready");
    // The session is still usable: a later refresh goes through.
    await expect(engine.refresh()).resolves.toEqual({});
    engine.destroy();
  });

  it("moves to expired and resolves session_expired on IR_08", async () => {
    const { engine } = await start(
      sequence(listBody([savedItem("tok_1")]), json(400, { error: { code: "IR_08" } })),
    );

    const result = await engine.refresh();

    expect(result.error?.code).toBe("session_expired");
    expect(engine.snapshot.getState().state).toBe("expired");
    engine.destroy();
  });

  it("moves to expired on IR_52 too", async () => {
    const { engine } = await start(sequence(listBody([]), json(400, { error: { code: "IR_52" } })));
    await engine.refresh();
    expect(engine.snapshot.getState().state).toBe("expired");
    engine.destroy();
  });

  it("completes the session when the refreshed payment is terminal", async () => {
    const { engine } = await start(sequence(listBody([]), listBody([], { status: "succeeded" })));

    await expect(engine.refresh()).resolves.toEqual({});

    expect(engine.snapshot.getState()).toMatchObject({
      state: "completed",
      payment: { status: "succeeded" },
    });
    engine.destroy();
  });

  it("re-arms the expiry timer from the refreshed expires_on", async () => {
    const { engine, timerDelays } = await start(
      sequence(
        listBody([], { expires_on: "2023-11-14 23:13:20.0" }),
        listBody([], { expires_on: "2023-11-15 00:13:20.0" }),
      ),
    );
    expect(timerDelays.at(-1)).toBe(HOUR);

    const armed = timerDelays.length;
    await engine.refresh();

    // The refresh also restarts E2, whose retries arm short timers of their own.
    expect(timerDelays.slice(armed)).toContain(2 * HOUR);
    engine.destroy();
  });

  it("throws flow_in_progress for an overlapping refresh and for a confirm during it", async () => {
    let release: (response: HttpResponse) => void = () => undefined;
    const pending = new Promise<HttpResponse>((resolve) => {
      release = resolve;
    });
    const { engine } = await start((request, index) =>
      index === 0 ? json(200, listBody([])) : pending,
    );

    const first = engine.refresh();
    await expect(engine.refresh()).rejects.toMatchObject({ code: "flow_in_progress" });
    await expect(engine.confirm()).rejects.toMatchObject({ code: "flow_in_progress" });
    release(json(200, listBody([])));
    await expect(first).resolves.toEqual({});

    // Back in ready: refresh works again.
    await expect(engine.refresh()).resolves.toEqual({});
    engine.destroy();
  });

  it("resolves session_expired when the session expires while the refresh is in flight", async () => {
    let now = NOW;
    const timers: (() => void)[] = [];
    const clock: ClockPort = {
      now: () => now,
      setTimeout: (callback) => timers.push(callback),
      clearTimeout: () => undefined,
    };
    let release: (response: HttpResponse) => void = () => undefined;
    const pending = new Promise<HttpResponse>((resolve) => {
      release = resolve;
    });
    const { engine } = await start(
      (request, index) =>
        index === 0 ? json(200, listBody([], { expires_on: "2023-11-14 23:13:20.0" })) : pending,
      {},
      clock,
    );

    const refreshed = engine.refresh();
    now = NOW + HOUR;
    for (const fire of timers.splice(0)) fire();
    expect(engine.snapshot.getState().state).toBe("expired");
    release(json(200, listBody([], { expires_on: "2023-11-14 23:13:20.0" })));

    await expect(refreshed).resolves.toMatchObject({ error: { code: "session_expired" } });
    expect(engine.snapshot.getState().state).toBe("expired");
    engine.destroy();
  });

  it("logs the timer reason when the expiry timer ends the session during a refresh", async () => {
    let now = NOW;
    const timers: (() => void)[] = [];
    const clock: ClockPort = {
      now: () => now,
      setTimeout: (callback) => timers.push(callback),
      clearTimeout: () => undefined,
    };
    const { engine, logs } = await start(
      (request, index) =>
        index === 0
          ? json(200, listBody([], { expires_on: "2023-11-14 23:13:20.0" }))
          : new Promise<HttpResponse>(() => undefined),
      {},
      clock,
    );

    const refreshing = engine.refresh().catch(() => undefined);
    now = NOW + HOUR;
    for (const fire of timers.splice(0)) fire();

    expect(logs.filter((log) => log.name === "session.expired")).toEqual([
      { name: "session.expired", attributes: { reason: "timer" } },
    ]);
    engine.destroy();
    await refreshing;
  });

  it("logs the backend reason when IR_08 ends the session during a refresh", async () => {
    const { engine, logs } = await start(
      sequence(listBody([]), json(400, { error: { code: "IR_08" } })),
    );
    await engine.refresh();
    expect(logs.filter((log) => log.name === "session.expired")).toEqual([
      { name: "session.expired", attributes: { reason: "backend" } },
    ]);
    engine.destroy();
  });

  describe("destroy", () => {
    it("rejects a refresh that is in flight with session_destroyed", async () => {
      const { engine, requests } = await start((request, index) =>
        index === 0 ? json(200, listBody([])) : new Promise<HttpResponse>(() => undefined),
      );
      const refreshing = engine.refresh();
      expect(requests).toHaveLength(2);
      engine.destroy();
      await expect(refreshing).rejects.toMatchObject({
        name: "IntegrationError",
        code: "session_destroyed",
      });
    });

    it("aborts the request of the refresh that is in flight", async () => {
      const signals: (AbortSignal | undefined)[] = [];
      const { engine } = await start((request, index) => {
        signals.push(request.signal);
        return index === 0 ? json(200, listBody([])) : new Promise<HttpResponse>(() => undefined);
      });
      void engine.refresh().catch(() => undefined);
      engine.destroy();
      expect(signals[1]?.aborted).toBe(true);
    });

    it("never applies a list that answers after destroy", async () => {
      let release: (response: HttpResponse) => void = () => undefined;
      const pending = new Promise<HttpResponse>((resolve) => {
        release = resolve;
      });
      const { engine } = await start((request, index) =>
        index === 0 ? json(200, listBody([])) : pending,
      );
      const refreshing = engine.refresh();
      const caught = refreshing.catch((error: unknown) => error);
      engine.destroy();
      release(json(200, listBody([], { amount: 2500 })));

      expect(await caught).toMatchObject({ code: "session_destroyed" });
      expect(engine.snapshot.getState().payment.amount).toBe(1000);
    });

    it("rejects a refresh whose list answered in the same tick as destroy", async () => {
      let release: (response: HttpResponse) => void = () => undefined;
      const pending = new Promise<HttpResponse>((resolve) => {
        release = resolve;
      });
      const { engine } = await start((request, index) =>
        index === 0 ? json(200, listBody([])) : pending,
      );
      const refreshing = engine.refresh();
      const caught = refreshing.catch((error: unknown) => error);
      release(json(200, listBody([], { amount: 2500 })));
      await Promise.resolve();
      engine.destroy();

      expect(await caught).toMatchObject({ code: "session_destroyed" });
    });

    it("never reports success for a list that destroy() overtook, whichever turn it lands in", async () => {
      const clear = vi.spyOn(SensitiveIntentPrefill.prototype, "clear");
      const dropped: number[] = [];
      for (let turns = 0; turns < 30; turns += 1) {
        let release: (response: HttpResponse) => void = () => undefined;
        const pending = new Promise<HttpResponse>((resolve) => {
          release = resolve;
        });
        const { engine } = await start((request, index) =>
          index === 0 ? json(200, listBody([])) : pending,
        );
        const refreshing = engine.refresh().then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
        release(json(200, listBody([], { amount: 2500 })));
        for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
        clear.mockClear();
        engine.destroy();
        const isAdopted = engine.snapshot.getState().payment.amount === 2500;
        const settled = await refreshing;
        if (isAdopted) {
          expect(settled).toEqual({ value: {} });
        } else {
          expect(settled).toMatchObject({ error: { code: "session_destroyed" } });
          dropped.push(clear.mock.calls.length);
        }
      }
      // A list that was read but not adopted has its prefill dropped beside the old one's.
      expect(Math.max(...dropped)).toBe(2);
      clear.mockRestore();
    });

    it("still rejects a refresh called after destroy", async () => {
      const { engine } = await start(sequence(listBody([])));
      engine.destroy();
      await expect(engine.refresh()).rejects.toMatchObject({ code: "session_destroyed" });
    });
  });

  it("throws flow_in_progress while a confirm is busy, and refreshes once it ended", async () => {
    let release: (response: HttpResponse) => void = () => undefined;
    const pending = new Promise<HttpResponse>((resolve) => {
      release = resolve;
    });
    const secureInput = {
      collect: () =>
        Promise.resolve(
          ok(
            markSensitive<CardParts>({
              cardNumber: "4242424242424242", // gitleaks:allow
              cardExpiry: { month: "12", year: "30" },
              cardCvc: "123",
            }),
          ),
        ),
    };
    const { engine } = await start(
      (request) => (request.method === "POST" ? pending : json(200, listBody([]))),
      { secureInput },
    );

    const confirming = engine.confirm();
    await Promise.resolve();
    await Promise.resolve();
    await expect(engine.refresh()).rejects.toMatchObject({ code: "flow_in_progress" });
    release(
      json(200, { payment_id: "pay_123", status: "succeeded", amount: 1000, currency: "USD" }),
    );
    await confirming;
    engine.destroy();
  });

  it("lets go of the caller's signal once it ended", async () => {
    const { engine } = await start(sequence(listBody([])));
    const caller = new AbortController();
    const added = vi.spyOn(caller.signal, "addEventListener");
    const removed = vi.spyOn(caller.signal, "removeEventListener");
    await engine.refresh({ signal: caller.signal });
    expect(removed.mock.calls.map(([type, listener]) => [type, listener])).toEqual(
      added.mock.calls.map(([type, listener]) => [type, listener]),
    );
    engine.destroy();
  });

  it("rejects with the signal's reason when aborted", async () => {
    const never = new Promise<HttpResponse>(() => undefined);
    const { engine } = await start((request, index) =>
      index === 0 ? json(200, listBody([])) : never,
    );
    const controller = new AbortController();
    const refreshing = engine.refresh({ signal: controller.signal });
    controller.abort(new Error("stop"));
    await expect(refreshing).rejects.toThrow("stop");
    // An aborted refresh returns the session to ready.
    await expect(engine.refresh({ signal: controller.signal })).rejects.toThrow("stop");
    engine.destroy();
  });

  it("resolves the matching error for an expired, completed or destroyed session", async () => {
    const completed = await start(sequence(listBody([], { status: "succeeded" })));
    expect((await completed.engine.refresh()).error?.code).toBe("session_completed");

    const expired = await start(sequence(json(400, { error: { code: "IR_08" } })));
    expect((await expired.engine.refresh()).error?.code).toBe("session_expired");

    completed.engine.destroy();
    await expect(completed.engine.refresh()).rejects.toMatchObject({ code: "session_destroyed" });
    expired.engine.destroy();
  });

  it("throws the IntegrationError of a rejected credential", async () => {
    const { engine } = await start(sequence(listBody([]), json(400, { error: { code: "IR_09" } })));
    await expect(engine.refresh()).rejects.toMatchObject({ code: "invalid_credential" });
    await expect(engine.refresh()).rejects.toMatchObject({ code: "invalid_credential" });
    engine.destroy();
  });
});
