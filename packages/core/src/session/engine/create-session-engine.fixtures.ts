// Test harness: a real session engine over a fake HttpPort with the recorded (trimmed) E2 config. Not shipped; only
// `*.test.ts` files import it. The body builders it answers with are in form-bridge/e1-e2-bodies.fixtures.ts.
import { e1Body, e2Body, json } from "../form-bridge/e1-e2-bodies.fixtures.js";
import { markSensitive } from "../../lib/brand.js";
import { ok } from "../../lib/result.js";
import type { ClockPort } from "../../ports/clock.js";
import type { HttpRequest, HttpResponse } from "../../ports/http.js";
import type { Logger } from "../../telemetry/logger.js";
import { createSessionEngine, type SessionEngineConfig } from "./create-session-engine.js";
import type { CardParts } from "../../ports/secure-input.js";

const CARD = markSensitive<CardParts>({
  cardNumber: "4242424242424242", // gitleaks:allow
  cardExpiry: { month: "12", year: "30" },
  cardCvc: "123",
});

export interface HarnessOptions {
  readonly e1?: (request: HttpRequest) => HttpResponse;
  readonly e2?: HttpResponse | Promise<HttpResponse>;
  readonly e4?: HttpResponse;
  readonly credential?: SessionEngineConfig["credential"];
  readonly formMessages?: SessionEngineConfig["formMessages"];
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
    formMessages: options.formMessages,
  };
  const result = await createSessionEngine(config);
  if (!result.ok) throw new Error("expected the engine to load");
  return { engine: result.value, requests, e2Requests, logs };
}

function defaultE1(): HttpResponse {
  return json(200, e1Body());
}
