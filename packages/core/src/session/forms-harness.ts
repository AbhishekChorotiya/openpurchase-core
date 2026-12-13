// Test harness: a real session engine over a fake HttpPort with the recorded (trimmed) E2 config. Not shipped; only
// `*.test.ts` files import it.
// The recorded fixture is test data of the forms layer, not part of its public surface.
import fixture from "../field-config/superposition/fixtures/sdk-config.card.json" with { type: "json" };
import { markSensitive } from "../lib/sensitive.js";
import { ok } from "../lib/result.js";
import type { ClockPort } from "../ports/clock.js";
import type { HttpRequest, HttpResponse } from "../ports/http.js";
import type { Logger } from "../telemetry/logger.js";
import { createSessionEngine, type SessionEngineConfig } from "./create-session-engine.js";
import type { SecureParts } from "./providers/secure-input.js";

export const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

const NETWORKS = [
  "Visa",
  "Mastercard",
  "AmericanExpress",
  "Discover",
  "JCB",
  "DinersClub",
  "UnionPay",
  "Interac",
  "CartesBancaires",
];

export function e1Body(intent: object = {}, saved: unknown[] = []): unknown {
  return {
    payment_methods_enabled: ["credit", "debit"].map((type) => ({
      payment_method: "card",
      payment_method_type: type,
      card_networks: NETWORKS,
      customer_acceptance_support: "supported",
    })),
    customer_payment_methods: saved,
    intent_data: {
      payment_id: "pay_123",
      status: "requires_payment_method",
      amount: 1000,
      currency: "USD",
      ...intent,
    },
  };
}

/** The recorded E2 body limited to the given connectors (the eligibility rules only; `raw_configs` is untouched). */
export function e2Body(...connectors: string[]): unknown {
  const keep = new Set(connectors);
  return {
    ...fixture,
    payment_methods: fixture.payment_methods.map((method) => ({
      ...method,
      payment_method_types: method.payment_method_types.map((type) => ({
        ...type,
        criteria_rules: type.criteria_rules.map((rule) => ({
          ...rule,
          eligible_connectors: rule.eligible_connectors.filter((name) => keep.has(name)),
        })),
      })),
    })),
  };
}

const CARD = markSensitive<SecureParts>({
  cardNumber: "4242424242424242", // gitleaks:allow
  cardExpiry: { month: "12", year: "30" },
  cardCvc: "123",
});

export interface HarnessOptions {
  readonly e1?: (request: HttpRequest) => HttpResponse;
  readonly e2?: HttpResponse | Promise<HttpResponse>;
  readonly e4?: HttpResponse;
  readonly credential?: SessionEngineConfig["credential"];
  /** Absent means false here; pass `undefined` explicitly to get the engine default (on). */
  readonly enforceRequiredFields?: boolean | undefined;
  /** While `on` is true every timer fires at once, so a wait that would last seconds ends at once. */
  readonly instantClock?: { on: boolean };
  readonly logs?: { name: string; attributes: unknown }[];
  readonly collected?: { count: number };
}

/** An engine whose confirm collects `CARD`, answers E4 with `succeeded` and records every request. */
export async function startEngine(options: HarnessOptions = {}) {
  const requests: HttpRequest[] = [];
  const e2Requests: HttpRequest[] = [];
  const logs = options.logs ?? [];
  const logger: Logger = {
    log: (name, attributes) => {
      logs.push({ name, attributes });
    },
    flush: () => undefined,
    destroy: () => undefined,
  };
  const clock: ClockPort = {
    now: () => 1_700_000_000_000,
    setTimeout: (callback, ms) => {
      if (ms <= 1500 || options.instantClock?.on === true) callback();
      return 0;
    },
    clearTimeout: () => undefined,
  };
  const config: SessionEngineConfig = {
    publishableKey: "pk_snd_123",
    credential: options.credential ?? { clientSecret: "pay_123_secret_abc" }, // gitleaks:allow
    apiBaseUrl: "https://api.example.test",
    locale: "en",
    client: { version: "0.0.0", source: "hyperswitch-web", platform: "web" },
    ports: {
      http: {
        send: (request) => {
          if (request.url.includes("/v1/sdk/configs/")) {
            e2Requests.push(request);
            return Promise.resolve(options.e2 ?? json(200, e2Body("cybersource")));
          }
          requests.push(request);
          if (request.method === "GET") return Promise.resolve((options.e1 ?? defaultE1)(request));
          return Promise.resolve(
            options.e4 ??
              json(200, {
                payment_id: "pay_123",
                status: "succeeded",
                amount: 1000,
                currency: "USD",
              }),
          );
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
    logger,
    secureInput: {
      collect: () => {
        if (options.collected) options.collected.count += 1;
        return Promise.resolve(ok(CARD));
      },
    },
    // Enforcement is on by default in the engine; a test that is not about it keeps the old behavior.
    enforceRequiredFields:
      "enforceRequiredFields" in options ? options.enforceRequiredFields : false,
  };
  const result = await createSessionEngine(config);
  if (!result.ok) throw new Error("expected the engine to load");
  return { engine: result.value, requests, e2Requests, logs };
}

function defaultE1(): HttpResponse {
  return json(200, e1Body());
}

/** The E4 request bodies (everything that is not a GET). */
export function confirmBodies(requests: readonly HttpRequest[]): Record<string, unknown>[] {
  return requests
    .filter((request) => request.method !== "GET")
    .map((request) => JSON.parse(String(request.body)) as Record<string, unknown>);
}
