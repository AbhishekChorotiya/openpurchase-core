// Tests for the payment-method session engine: load, the lifecycle, tokenize, the lost-answer rule, expiry, and that no
// token or card detail leaves any way but the tokenize reply.
import { describe, expect, it, vi } from "vitest";

import {
  PUBLISHABLE_KEY,
  SENSITIVE,
  SESSION_ID,
  SESSION_TOKEN,
  sdkAuthorization,
  sessionBody,
  tokenWith,
  tokenizedBody,
} from "../../api/readers/v2/session.fixtures.js";
import { IntegrationError } from "../../errors/integration-error.js";
import type { OpError } from "../../errors/op-error.js";
import { markSensitive, type Sensitive } from "../../lib/brand.js";
import { ok, type Result } from "../../lib/result.js";
import type { PaymentMethodSessionSnapshot } from "../../public/payment-method-session.js";
import type { HttpRequest, HttpResponse } from "../../ports/http.js";
import type { CardParts, FieldErrors, SecureInputProvider } from "../../ports/secure-input.js";
import {
  createTokenizationEngine,
  type TokenizationEngine,
  type TokenizationEngineConfig,
} from "./create-tokenization-engine.js";
import { derivePaymentMethodSessionEvents } from "../state/session-events.js";
import { fakeClock, flush, type FakeClock } from "../wallets/flow/wallets.fixtures.js";

const NOW = Date.parse("2026-12-20T10:00:00.000Z");
const SESSION_URL = `https://api.example.test/v2/payment-method-sessions/${SESSION_ID}`;
const CONFIRM_URL = `${SESSION_URL}/confirm`;

const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

const CARD = markSensitive<CardParts>({
  cardNumber: "4242424242424242",
  cardExpiry: { month: "12", year: "2030" },
  cardCvc: "987",
});

function cardInput(
  result: Result<Sensitive<CardParts>, FieldErrors | OpError> = ok(CARD),
): SecureInputProvider {
  return { collect: () => Promise.resolve(result) };
}

type Respond = (request: HttpRequest) => HttpResponse | Promise<HttpResponse>;

const answers: Respond = (request) =>
  request.method === "GET" ? json(200, sessionBody()) : json(200, tokenizedBody());

interface Harness {
  readonly engine: TokenizationEngine;
  readonly requests: HttpRequest[];
  readonly logs: { readonly name: string; readonly attributes: unknown }[];
  readonly clock: FakeClock;
}

function configOf(
  respond: Respond,
  { requests = [], logs = [], clock = fakeClock(NOW) }: Partial<Omit<Harness, "engine">> = {},
): TokenizationEngineConfig {
  return {
    publishableKey: PUBLISHABLE_KEY,
    credential: { sdkAuthorization: SESSION_TOKEN },
    apiBaseUrl: "https://api.example.test",
    pathPrefix: "v2",
    locale: "en",
    ports: {
      http: {
        send: (request) => {
          requests.push(request);
          return Promise.resolve(respond(request));
        },
      },
      clock,
      device: {
        browserName: () => "Chrome",
        browserInfo: () => ({
          userAgent: "Agent/1.0",
          language: "en",
          colorDepth: 24,
          screenHeight: 900,
          screenWidth: 1440,
          timeZone: 0,
        }),
      },
    },
    nextId: () => "req-1",
    logger: {
      log: (name, attributes) => logs.push({ name, attributes }),
      flush: () => undefined,
      destroy: () => undefined,
    },
    secureInput: cardInput(),
  };
}

async function open(
  respond: Respond = answers,
  extra: Partial<TokenizationEngineConfig> = {},
): Promise<Harness> {
  const requests: HttpRequest[] = [];
  const logs: Harness["logs"] = [];
  const clock = fakeClock(NOW);
  const result = await createTokenizationEngine({
    ...configOf(respond, { requests, logs, clock }),
    ...extra,
  });
  if (!result.ok) throw new Error(`expected the engine to load: ${result.error.code}`);
  return { engine: result.value, requests, logs, clock };
}

const posts = (requests: readonly HttpRequest[]): HttpRequest[] =>
  requests.filter((request) => request.method === "POST");

const bodyOf = (request: HttpRequest | undefined): unknown => JSON.parse(request?.body ?? "null");

describe("load", () => {
  it("reads the session with the token only, and the snapshot holds an id and a state", async () => {
    const { engine, requests } = await open();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "GET", url: SESSION_URL });
    expect(requests[0]?.headers["Authorization"]).toBe(SESSION_TOKEN);
    expect(requests[0]?.headers).not.toHaveProperty("api-key");
    expect(requests[0]?.url).not.toContain("client_secret");
    expect(engine.snapshot.getState()).toEqual({ id: SESSION_ID, state: "ready" });
    engine.destroy();
  });

  it("resolves an expired session as expired, with nothing to do", async () => {
    const { engine, logs } = await open(() => json(404, { error: { code: "IR_37" } }));
    expect(engine.snapshot.getState()).toEqual({ id: SESSION_ID, state: "expired" });
    expect(logs).toContainEqual({ name: "session.expired", attributes: { reason: "backend" } });
    expect(await engine.tokenize()).toMatchObject({ error: { code: "session_expired" } });
  });

  it("throws the integration's mistake: IR_01 is a credential, profile or key mismatch, not an expiry", async () => {
    await expect(open(() => json(401, { error: { code: "IR_01" } }))).rejects.toMatchObject({
      code: "invalid_credential",
    });
  });

  it("resolves a failed load as an error value", async () => {
    const result = await createTokenizationEngine(
      configOf(() => json(400, { error: { code: "IR_06" } })),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "internal_error" } });
  });

  it("refuses a payment's token before any request", async () => {
    const requests: HttpRequest[] = [];
    const config = configOf(() => json(200, sessionBody()), { requests });
    await expect(
      createTokenizationEngine({
        ...config,
        credential: { sdkAuthorization: tokenWith({ payment_id: "pay_1" }) },
      }),
    ).rejects.toMatchObject({ code: "invalid_credential" });
    expect(requests).toEqual([]);
  });
});

describe("tokenize", () => {
  it("stores the card and returns the token, the card summary and the storage", async () => {
    const { engine, requests } = await open();
    const result = await engine.tokenize({ consent: "accepted" });
    expect(result).toEqual({
      paymentMethod: {
        token: "token_new",
        type: "card",
        card: { brand: "Visa", last4: "4242", expiryMonth: "12", expiryYear: "2030" },
        storage: "persistent",
      },
    });
    const [request] = posts(requests);
    expect(request).toMatchObject({ method: "POST", url: CONFIRM_URL });
    expect(request?.headers["Authorization"]).toBe(SESSION_TOKEN);
    expect(request?.url).not.toContain("client_secret");
    expect(request?.body).not.toContain("client_secret");
    expect(bodyOf(request)).toMatchObject({
      payment_method_type: "card",
      payment_method_data: { card: { card_number: "4242424242424242", card_cvc: "987" } },
      customer_acceptance: {
        acceptance_type: "online",
        accepted_at: new Date(NOW).toISOString(),
        online: { user_agent: "Agent/1.0" },
      },
    });
    engine.destroy();
  });

  it("sends no customer acceptance unless the merchant passes its consent", async () => {
    const { engine, requests } = await open();
    await engine.tokenize();
    expect(bodyOf(posts(requests)[0])).not.toHaveProperty("customer_acceptance");
    engine.destroy();
  });

  it("reports what stuck: a volatile storage comes back as volatile", async () => {
    const { engine } = await open((request) =>
      request.method === "GET"
        ? json(200, sessionBody())
        : json(200, tokenizedBody({ storage_type: "volatile" })),
    );
    expect(await engine.tokenize()).toMatchObject({ paymentMethod: { storage: "volatile" } });
    engine.destroy();
  });

  it("completes the session on the first success: a second call is session_completed and sends nothing", async () => {
    const { engine, requests } = await open();
    await engine.tokenize();
    expect(engine.snapshot.getState().state).toBe("completed");
    const before = requests.length;
    expect(await engine.tokenize()).toMatchObject({
      error: { code: "session_completed", type: "session_error" },
    });
    expect(requests).toHaveLength(before);
    engine.destroy();
  });

  it("returns a card that fails its own validation as an error, with no request, and stays ready", async () => {
    const { engine, requests } = await open(answers, {
      secureInput: cardInput({
        ok: false,
        error: [{ field: "cardNumber", code: "card_number_invalid" }],
      }),
    });
    const result = await engine.tokenize();
    expect(result).toMatchObject({ error: { code: "card_number_invalid", field: "cardNumber" } });
    expect(posts(requests)).toEqual([]);
    expect(engine.snapshot.getState().state).toBe("ready");
    engine.destroy();
  });

  it("throws unknown_payment_method when no card element is mounted, and stays ready", async () => {
    const { engine } = await open(answers, { secureInput: undefined });
    await expect(engine.tokenize()).rejects.toMatchObject({ code: "unknown_payment_method" });
    expect(engine.snapshot.getState().state).toBe("ready");
    engine.destroy();
  });

  it("ends the flow when the secure input throws, so the next call can start", async () => {
    const { engine } = await open(answers, {
      secureInput: {
        collect: () => Promise.reject(new IntegrationError("required_field_missing", "partial")),
      },
    });
    await expect(engine.tokenize()).rejects.toMatchObject({ code: "required_field_missing" });
    expect(engine.snapshot.getState().state).toBe("ready");
    engine.destroy();
  });

  it("is single flight: a second tokenize or a refresh while one runs throws flow_in_progress", async () => {
    const gate = deferred<HttpResponse>();
    const { engine, requests } = await open((request) =>
      request.method === "GET" ? json(200, sessionBody()) : gate.promise,
    );
    const first = engine.tokenize();
    await flush();
    expect(engine.snapshot.getState().state).toBe("busy");
    await expect(engine.tokenize()).rejects.toMatchObject({ code: "flow_in_progress" });
    await expect(engine.refresh()).rejects.toMatchObject({ code: "flow_in_progress" });
    gate.resolve(json(200, tokenizedBody()));
    expect(await first).toMatchObject({ paymentMethod: { token: "token_new" } });
    expect(posts(requests)).toHaveLength(1);
    engine.destroy();
  });

  it("maps a refusal after the card was stored: next_action is next_action_unsupported", async () => {
    const { engine } = await open((request) =>
      request.method === "GET"
        ? json(200, sessionBody())
        : json(200, tokenizedBody({ next_action: { type: "redirect_to_url" } })),
    );
    expect(await engine.tokenize()).toMatchObject({
      error: { code: "next_action_unsupported", type: "payment_error" },
    });
    // The method was stored: the session is complete, and a second tokenize would store a second method.
    expect(engine.snapshot.getState().state).toBe("completed");
    expect(await engine.tokenize()).toMatchObject({ error: { code: "session_completed" } });
    engine.destroy();
  });

  it("returns a failure of the backend as an error, and an IR_37 expires the session", async () => {
    const failed = await open((request) =>
      request.method === "GET" ? json(200, sessionBody()) : json(400, { error: { code: "IR_06" } }),
    );
    expect(await failed.engine.tokenize()).toMatchObject({
      error: { code: "internal_error", isRetryable: false },
    });
    expect(failed.engine.snapshot.getState().state).toBe("ready");

    const expired = await open((request) =>
      request.method === "GET" ? json(200, sessionBody()) : json(404, { error: { code: "IR_37" } }),
    );
    expect(await expired.engine.tokenize()).toMatchObject({ error: { code: "session_expired" } });
    expect(expired.engine.snapshot.getState().state).toBe("expired");
  });

  it("throws an IR_01 after the session was ready: the credential is the integration's", async () => {
    const { engine } = await open((request) =>
      request.method === "GET" ? json(200, sessionBody()) : json(401, { error: { code: "IR_01" } }),
    );
    await expect(engine.tokenize()).rejects.toMatchObject({ code: "invalid_credential" });
    expect(engine.snapshot.getState().state).toBe("ready");
  });
});

describe("a lost answer", () => {
  const lost = (confirm: Respond, afterWrite: Respond): Respond => {
    let hasConfirmed = false;
    return (request) => {
      if (request.method === "GET") return hasConfirmed ? afterWrite(request) : answers(request);
      hasConfirmed = true;
      return confirm(request);
    };
  };

  it("is payment_outcome_unknown, not retryable, when one read shows a token the session did not have", async () => {
    const { engine, requests } = await open(
      lost(
        () => json(503, {}),
        () =>
          json(
            200,
            sessionBody({
              associated_payment_methods: [
                { payment_method_token: { type: "single_use", data: "token_lost" } },
              ],
            }),
          ),
      ),
    );
    const result = await engine.tokenize();
    expect(result).toMatchObject({
      error: { code: "payment_outcome_unknown", isRetryable: false },
    });
    // The load, the confirm and exactly one read.
    expect(requests.map((request) => request.method)).toEqual(["GET", "POST", "GET"]);
    // Nothing was stored as far as the page knows: the session stays usable, the merchant checks its server first.
    expect(engine.snapshot.getState().state).toBe("ready");
    engine.destroy();
  });

  it("keeps the retryable error when the session shows no new token", async () => {
    const { engine } = await open(
      lost(
        () => json(503, {}),
        () => json(200, sessionBody()),
      ),
    );
    expect(await engine.tokenize()).toMatchObject({
      error: { code: "internal_error", isRetryable: true },
    });
    engine.destroy();
  });

  it("is unknown when that read fails too", async () => {
    const { engine } = await open(
      lost(
        () => json(503, {}),
        () => json(400, { error: { code: "IR_06" } }),
      ),
    );
    expect(await engine.tokenize()).toMatchObject({ error: { code: "payment_outcome_unknown" } });
    engine.destroy();
  });

  it("is unknown when destroy() ends the request, without reading the session again", async () => {
    const { engine, requests } = await open((request) =>
      request.method === "GET" ? json(200, sessionBody()) : never(request),
    );
    const pending = engine.tokenize();
    await flush();
    engine.destroy();
    expect(await pending).toMatchObject({ error: { code: "payment_outcome_unknown" } });
    expect(requests.map((request) => request.method)).toEqual(["GET", "POST"]);
    expect(engine.snapshot.getState().state).toBe("destroyed");
  });

  it("is unknown when the flow deadline passes", async () => {
    const { engine, clock, requests } = await open((request) =>
      request.method === "GET" ? json(200, sessionBody()) : never(request),
    );
    const pending = engine.tokenize();
    await flush();
    clock.advance(100_000);
    expect(await pending).toMatchObject({ error: { code: "payment_outcome_unknown" } });
    expect(requests.map((request) => request.method)).toEqual(["GET", "POST"]);
    engine.destroy();
  });
});

describe("expiry", () => {
  it("expires from expires_at by the timer, and a tokenize then answers session_expired", async () => {
    const { engine, clock, logs } = await open();
    const states: string[] = [];
    engine.snapshot.subscribe((state) => states.push(state.state));
    clock.advance(15 * 60_000 - 1);
    expect(engine.snapshot.getState().state).toBe("ready");
    clock.advance(1);
    expect(engine.snapshot.getState().state).toBe("expired");
    expect(states).toEqual(["expired"]);
    expect(logs).toContainEqual({ name: "session.expired", attributes: { reason: "timer" } });
    expect(await engine.tokenize()).toMatchObject({ error: { code: "session_expired" } });
    engine.destroy();
  });

  it("does not expire a session that was destroyed, and stops its timer", async () => {
    const { engine, clock } = await open();
    engine.destroy();
    clock.advance(60 * 60_000);
    expect(engine.snapshot.getState().state).toBe("destroyed");
  });
});

describe("refresh", () => {
  it("reads the session again and stays ready", async () => {
    const { engine, requests } = await open();
    expect(await engine.refresh()).toEqual({});
    expect(requests.map((request) => request.method)).toEqual(["GET", "GET"]);
    expect(engine.snapshot.getState().state).toBe("ready");
    engine.destroy();
  });

  it("keeps the session as it was when the read fails, and expires it on IR_37", async () => {
    let answer: HttpResponse = json(400, { error: { code: "IR_06" } });
    let isLoaded = false;
    const { engine } = await open(() => {
      if (!isLoaded) {
        isLoaded = true;
        return json(200, sessionBody());
      }
      return answer;
    });
    expect(await engine.refresh()).toMatchObject({ error: { code: "internal_error" } });
    expect(engine.snapshot.getState().state).toBe("ready");
    answer = json(404, { error: { code: "IR_37" } });
    expect(await engine.refresh()).toMatchObject({ error: { code: "session_expired" } });
    expect(engine.snapshot.getState().state).toBe("expired");
  });

  it("answers session_completed after a tokenize and throws session_destroyed after destroy()", async () => {
    const { engine } = await open();
    await engine.tokenize();
    expect(await engine.refresh()).toMatchObject({ error: { code: "session_completed" } });
    engine.destroy();
    await expect(engine.refresh()).rejects.toMatchObject({ code: "session_destroyed" });
    await expect(engine.tokenize()).rejects.toMatchObject({ code: "session_destroyed" });
  });

  it("ends with the caller's signal and leaves the session ready", async () => {
    const gate = deferred<HttpResponse>();
    let isLoaded = false;
    const { engine } = await open(() => {
      if (!isLoaded) {
        isLoaded = true;
        return json(200, sessionBody());
      }
      return gate.promise;
    });
    const controller = new AbortController();
    const pending = engine.refresh({ signal: controller.signal });
    await flush();
    controller.abort(new Error("stop"));
    await expect(pending).rejects.toThrow("stop");
    expect(engine.snapshot.getState().state).toBe("ready");
    engine.destroy();
  });
});

describe("what leaves the engine", () => {
  const leaks = [
    "token_new",
    "token_old",
    "4242",
    "Visa",
    "987",
    SENSITIVE.holderName,
    SENSITIVE.isin,
    SENSITIVE.fingerprint,
    SENSITIVE.clientSecret,
    SENSITIVE.cvcStorage,
    SESSION_TOKEN,
  ];

  it("keeps the token and the card out of snapshots, events and logs; only the reply carries them", async () => {
    const { engine, logs } = await open();
    const seen: PaymentMethodSessionSnapshot[] = [engine.snapshot.getState()];
    const events: unknown[] = [];
    engine.snapshot.subscribe((next, previous) => {
      seen.push(next);
      events.push(...derivePaymentMethodSessionEvents(previous, next));
    });
    const result = await engine.tokenize({ consent: "accepted" });
    seen.push(engine.snapshot.getState());
    engine.destroy();

    expect(JSON.stringify(result)).toContain("token_new");
    const visible = JSON.stringify([seen, events, logs]);
    for (const leak of leaks) expect(visible).not.toContain(leak);
    // The snapshot is only ever an id and a state.
    for (const snapshot of seen) expect(Object.keys(snapshot).sort()).toEqual(["id", "state"]);
  });

  it("keeps them out of the error of a failed tokenize and of a lost answer", async () => {
    const { engine, logs } = await open((request) =>
      request.method === "GET"
        ? json(200, sessionBody())
        : json(503, { error: { code: "IR_06", message: "token_new 4242" } }),
    );
    const result = await engine.tokenize();
    expect(JSON.stringify([result, logs])).not.toContain("4242");
    expect(JSON.stringify([result, logs])).not.toContain("token_new");
    engine.destroy();
  });
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// A request that is answered only by an abort, as a lost response is.
function never(request: HttpRequest): Promise<HttpResponse> {
  return new Promise((...[, reject]) => {
    request.signal?.addEventListener("abort", () => {
      reject(new Error("aborted"));
    });
  });
}

describe("what the engine hands on to its requests", () => {
  // The first read loads the session; `later` answers every read after it.
  const afterLoad = (later: Respond): Respond => {
    let isLoaded = false;
    return (request) => {
      if (isLoaded) return later(request);
      isLoaded = true;
      return json(200, sessionBody());
    };
  };

  it("checks the authorization against its own publishable key", async () => {
    const { engine } = await open(answers, {
      publishableKey: "pk_snd_own",
      credential: {
        sdkAuthorization: sdkAuthorization({
          profile_id: "pro_1",
          publishable_key: "pk_snd_own",
          client_secret: "cs_v2_marker",
          payment_method_session_id: SESSION_ID,
        }),
      },
    });
    expect(engine.snapshot.getState().state).toBe("ready");
    engine.destroy();
  });

  it("sends acceptance for the exact consent value only", async () => {
    const { engine, requests } = await open();
    const result: unknown = Reflect.apply(engine.tokenize.bind(engine), undefined, [
      { consent: "declined" },
    ]);
    await result;
    expect(bodyOf(posts(requests)[0])).not.toHaveProperty("customer_acceptance");
    engine.destroy();
  });

  it("asks nothing more after a definitive refusal of the card", async () => {
    const { engine, requests } = await open((request) =>
      request.method === "GET" ? json(200, sessionBody()) : json(400, { error: { code: "IR_06" } }),
    );
    await engine.tokenize();
    expect(requests.map((request) => request.method)).toEqual(["GET", "POST"]);
    engine.destroy();
  });

  it("reads once, without a retry, after a lost answer", async () => {
    const { engine, requests } = await open(afterLoad(() => json(503, {})));
    const pending = engine.tokenize();
    await flush();
    expect(requests.map((request) => request.method)).toEqual(["GET", "POST", "GET"]);
    expect(await pending).toMatchObject({ error: { code: "payment_outcome_unknown" } });
    engine.destroy();
  });

  it("ends the read after a lost answer when the session is destroyed", async () => {
    let hasPosted = false;
    const { engine, requests } = await open((request) => {
      if (request.method === "POST") {
        hasPosted = true;
        return json(503, {});
      }
      return hasPosted ? never(request) : json(200, sessionBody());
    });
    const pending = engine.tokenize();
    await flush();
    expect(requests.map((request) => request.method)).toEqual(["GET", "POST", "GET"]);
    engine.destroy();
    expect(await pending).toMatchObject({ error: { code: "payment_outcome_unknown" } });
  });

  it("is unknown when the read shows the old token beside a new one", async () => {
    let hasPosted = false;
    const token = (data: string) => ({ payment_method_token: { type: "single_use", data } });
    const { engine } = await open((request) => {
      if (request.method === "POST") {
        hasPosted = true;
        return json(503, {});
      }
      return json(
        200,
        hasPosted
          ? sessionBody({ associated_payment_methods: [token("token_old"), token("token_lost")] })
          : sessionBody(),
      );
    });
    expect(await engine.tokenize()).toMatchObject({ error: { code: "payment_outcome_unknown" } });
    engine.destroy();
  });

  it("answers an ended session before it asks for a card element", async () => {
    const { engine, clock } = await open(answers, { secureInput: undefined });
    clock.advance(15 * 60_000);
    expect(await engine.tokenize()).toMatchObject({ error: { code: "session_expired" } });
    engine.destroy();
  });

  it("names the call that was refused as not ended", async () => {
    const { engine } = await open((request) =>
      request.method === "GET" ? json(200, sessionBody()) : never(request),
    );
    void engine.tokenize();
    await expect(engine.tokenize()).rejects.toThrow("tokenize(): a tokenize() or a refresh()");
    await expect(engine.refresh()).rejects.toThrow("refresh(): a tokenize() or a refresh()");
    engine.destroy();
  });

  it("leaves no deadline armed after a tokenize", async () => {
    const clock = fakeClock(NOW);
    const armed = new Map<unknown, number>();
    const { engine } = await open(answers, {
      ports: {
        ...configOf(answers).ports,
        clock: {
          now: () => clock.now(),
          setTimeout: (callback, ms) => {
            const handle = clock.setTimeout(callback, ms);
            armed.set(handle, ms);
            return handle;
          },
          clearTimeout: (handle) => {
            armed.delete(handle);
            clock.clearTimeout(handle);
          },
        },
      },
    });
    await engine.tokenize();
    expect([...armed.values()]).not.toContain(100_000);
    engine.destroy();
  });

  it("tells subscribers nothing for a refresh, and logs the state changes a tokenize makes", async () => {
    const { engine, logs } = await open();
    const states: string[] = [];
    engine.snapshot.subscribe((state) => states.push(state.state));
    await engine.refresh();
    expect(states).toEqual([]);
    expect(logs).toEqual([]);
    await engine.tokenize();
    expect(logs.filter((log) => log.name === "session.state.changed")).toEqual([
      {
        name: "session.state.changed",
        attributes: {
          "openpurchase.session.from": "ready",
          "openpurchase.session.to": "busy",
        },
      },
      {
        name: "session.state.changed",
        attributes: {
          "openpurchase.session.from": "busy",
          "openpurchase.session.to": "completed",
        },
      },
    ]);
    engine.destroy();
  });

  it("adopts the expiry a refresh reads", async () => {
    const { engine, clock } = await open(
      afterLoad(() => json(200, sessionBody({ expires_at: "2026-12-20T11:00:00.000Z" }))),
    );
    await engine.refresh();
    clock.advance(15 * 60_000);
    expect(engine.snapshot.getState().state).toBe("ready");
    clock.advance(45 * 60_000);
    expect(engine.snapshot.getState().state).toBe("expired");
    engine.destroy();
  });

  it("answers session_expired when the session expires while a refresh reads it", async () => {
    const gate = deferred<HttpResponse>();
    const { engine, clock } = await open(afterLoad(() => gate.promise));
    const pending = engine.refresh();
    clock.advance(15 * 60_000);
    gate.resolve(json(200, sessionBody()));
    expect(await pending).toMatchObject({ error: { code: "session_expired" } });
    expect(engine.snapshot.getState().state).toBe("expired");
    engine.destroy();
  });

  it("aborts the read of a refresh for a signal that is already aborted or aborts meanwhile", async () => {
    for (const isEarly of [true, false]) {
      const signals: (AbortSignal | undefined)[] = [];
      const { engine } = await open(
        afterLoad((request) => {
          signals.push(request.signal);
          return never(request);
        }),
      );
      const caller = new AbortController();
      const added = vi.spyOn(caller.signal, "addEventListener");
      const removed = vi.spyOn(caller.signal, "removeEventListener");
      if (isEarly) caller.abort(new Error("stop"));
      const pending = engine.refresh({ signal: caller.signal });
      if (!isEarly) caller.abort(new Error("stop"));
      await expect(pending).rejects.toThrow("stop");
      expect(signals.every((signal) => signal?.aborted !== false)).toBe(true);
      expect(removed.mock.calls.length).toBeGreaterThanOrEqual(added.mock.calls.length);
      engine.destroy();
    }
  });

  it("rejects a refresh that destroy() ends, and aborts its read", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const { engine } = await open(
      afterLoad((request) => {
        signals.push(request.signal);
        return never(request);
      }),
    );
    const pending = engine.refresh();
    engine.destroy();
    await expect(pending).rejects.toMatchObject({ code: "session_destroyed" });
    expect(signals[0]?.aborted).toBe(true);
  });

  it("never reports success for a read that destroy() overtook before it was adopted", async () => {
    for (let turns = 0; turns < 30; turns += 1) {
      const gate = deferred<HttpResponse>();
      const clock = fakeClock(NOW);
      const waits: number[] = [];
      const { engine } = await open(
        afterLoad(() => gate.promise),
        {
          ports: {
            ...configOf(afterLoad(() => gate.promise)).ports,
            clock: {
              now: () => clock.now(),
              setTimeout: (callback, ms) => {
                waits.push(ms);
                return clock.setTimeout(callback, ms);
              },
              clearTimeout: (handle) => {
                clock.clearTimeout(handle);
              },
            },
          },
        },
      );
      const settled = engine.refresh().then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      gate.resolve(json(200, sessionBody({ expires_at: "2026-12-20T11:00:00.000Z" })));
      for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
      engine.destroy();
      // Adopting the read arms the expiry it brought.
      const isAdopted = waits.includes(60 * 60_000);
      expect(await settled).toMatchObject(
        isAdopted ? { value: {} } : { error: { code: "session_destroyed" } },
      );
    }
  });
});
