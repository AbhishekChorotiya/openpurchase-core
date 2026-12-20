// Tests for the TokenizationGateway: routes, headers, what never goes into a URL or a body, retries and failures.
import { describe, expect, it } from "vitest";

import { markSensitive } from "../lib/brand.js";
import type { HttpRequest, HttpResponse } from "../ports/http.js";
import {
  parsePaymentMethodSessionCredential,
  type PaymentMethodSessionCredential,
} from "./credential.js";
import {
  collect,
  listBody,
  PUBLISHABLE_KEY,
  SESSION_ID,
  SESSION_TOKEN,
  sessionBody,
  tokenizedBody,
} from "./readers/v2/session.fixtures.js";
import { createV2TokenizationGateway, type TokenizationGateway } from "./tokenization-gateway.js";
import type { WriteDrops } from "./requests/confirm/contributors/contributor.js";
import type { ContractIssue } from "./tolerant.js";

const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

const CARD = markSensitive({
  number: "4242424242424242",
  expiryMonth: "12",
  expiryYear: "2030",
  cvc: "123",
});

function gatewayFor(
  respond: (request: HttpRequest) => HttpResponse,
  {
    credential = parsePaymentMethodSessionCredential(
      { sdkAuthorization: SESSION_TOKEN },
      { publishableKey: PUBLISHABLE_KEY },
    ),
    pathPrefix = "v2",
  }: { credential?: PaymentMethodSessionCredential; pathPrefix?: string } = {},
): {
  gateway: TokenizationGateway;
  requests: HttpRequest[];
  issues: ContractIssue[];
  drops: WriteDrops[];
} {
  const requests: HttpRequest[] = [];
  const { issues, report } = collect();
  const drops: WriteDrops[] = [];
  const gateway = createV2TokenizationGateway({
    baseUrl: "https://api.example.test/",
    pathPrefix,
    credential,
    locale: "de",
    ports: {
      http: {
        send: (request) => {
          requests.push(request);
          return Promise.resolve(respond(request));
        },
      },
      // Retries wait on timers that never fire here, so a retried call would hang the test.
      clock: {
        now: () => Date.UTC(2026, 11, 20, 10),
        setTimeout: () => 0,
        clearTimeout: () => undefined,
      },
    },
    nextId: () => "req-1",
    messages: (code) => code,
    reportContract: report,
    reportDrops: (reported) => drops.push(reported),
  });
  return { gateway, requests, issues, drops };
}

const URL_OF_SESSION = `https://api.example.test/v2/payment-method-sessions/${SESSION_ID}`;

describe("retrieveSession", () => {
  it("gets the session with the token as the only credential and no client headers", async () => {
    const { gateway, requests } = gatewayFor(() => json(200, sessionBody()));
    const result = await gateway.retrieveSession({ isSingleAttempt: true });

    expect(result).toEqual({
      ok: true,
      value: {
        expiresAt: "2026-12-20T10:15:00.000Z",
        storage: "persistent",
        tokens: ["token_old"],
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "GET", url: URL_OF_SESSION });
    expect(requests[0]?.headers).toEqual({
      Authorization: SESSION_TOKEN,
      "Accept-Language": "de",
      "X-Request-Id": "req-1",
    });
    expect(requests[0]?.body).toBeUndefined();
  });

  it("is sent once for a caller on a deadline, even after a 5xx", async () => {
    const single = gatewayFor(() => json(503, {}));
    expect(await single.gateway.retrieveSession({ isSingleAttempt: true })).toMatchObject({
      ok: false,
      error: { error: { code: "internal_error", isRetryable: true } },
    });
    expect(single.requests).toHaveLength(1);
  });
});

describe("listMethods", () => {
  it("lists under the prefix of the deployment, and only that one", async () => {
    for (const pathPrefix of ["v2", "v1"]) {
      const { gateway, requests } = gatewayFor(() => json(200, listBody()), { pathPrefix });
      const result = await gateway.listMethods();
      expect(result.ok && result.value.methods).toHaveLength(2);
      expect(requests[0]?.url).toBe(
        `https://api.example.test/${pathPrefix}/payment-method-sessions/${SESSION_ID}/list-payment-methods`,
      );
    }
  });

  it("reports an unusable list", async () => {
    const { gateway, issues } = gatewayFor(() => json(200, { nope: true }));
    expect(await gateway.listMethods()).toMatchObject({
      ok: false,
      error: { error: { code: "api_unexpected_response" } },
    });
    expect(issues).toEqual([
      {
        kind: "schema_mismatch",
        endpoint: "listPaymentMethodSessionMethods",
        path: "payment_methods_enabled",
      },
    ]);
  });
});

describe("tokenize", () => {
  it("posts the card to confirm with a JSON content type and no consent the merchant did not give", async () => {
    const { gateway, requests } = gatewayFor(() => json(200, tokenizedBody()));
    const result = await gateway.tokenize({ card: CARD });

    expect(result).toMatchObject({ ok: true, value: { kind: "tokenized", token: "token_new" } });
    expect(requests[0]).toMatchObject({ method: "POST", url: `${URL_OF_SESSION}/confirm` });
    expect(requests[0]?.headers).toMatchObject({
      "Content-Type": "application/json",
      Authorization: SESSION_TOKEN,
    });
    const body: unknown = JSON.parse(requests[0]?.body ?? "");
    expect(body).toEqual({
      payment_method_type: "card",
      payment_method_data: {
        card: {
          card_number: "4242424242424242",
          card_exp_month: "12",
          card_exp_year: "2030",
          card_cvc: "123",
        },
      },
    });
  });

  it("sends the acceptance with the clock's time when the merchant gave one", async () => {
    const { gateway, requests } = gatewayFor(() => json(200, tokenizedBody()));
    await gateway.tokenize({ card: CARD, acceptance: { userAgent: "UA/1" } });
    expect(JSON.parse(requests[0]?.body ?? "")).toMatchObject({
      customer_acceptance: {
        acceptance_type: "online",
        accepted_at: "2026-12-20T10:00:00.000Z",
        online: { user_agent: "UA/1" },
      },
    });
  });

  it("is never retried: a 5xx or a lost answer is one request", async () => {
    const failing = gatewayFor(() => json(503, {}));
    expect(await failing.gateway.tokenize({ card: CARD })).toMatchObject({
      ok: false,
      error: { error: { code: "internal_error", isRetryable: true } },
    });
    expect(failing.requests).toHaveLength(1);

    const lost = createV2TokenizationGateway({
      baseUrl: "https://api.example.test",
      pathPrefix: "v2",
      credential: parsePaymentMethodSessionCredential(
        { sdkAuthorization: SESSION_TOKEN },
        { publishableKey: PUBLISHABLE_KEY },
      ),
      locale: "en",
      ports: {
        http: { send: () => Promise.reject(new Error("offline")) },
        clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined },
      },
      nextId: () => "r",
      messages: (code) => code,
      reportContract: () => undefined,
      reportDrops: () => undefined,
    });
    expect(await lost.tokenize({ card: CARD })).toMatchObject({
      ok: false,
      error: { error: { code: "network_offline", isRetryable: true } },
    });
  });

  it("returns a next action as a reading, not as a failure", async () => {
    const { gateway } = gatewayFor(() =>
      json(200, tokenizedBody({ next_action: { type: "redirect_to_url" } })),
    );
    expect(await gateway.tokenize({ card: CARD })).toEqual({
      ok: true,
      value: { kind: "next_action" },
    });
  });

  it("maps the v2 failures: IR_01 is the integration's, IR_37 the expired session", async () => {
    const rejected = gatewayFor(() => json(401, { error: { code: "IR_01" } }));
    expect(await rejected.gateway.tokenize({ card: CARD })).toMatchObject({
      ok: false,
      error: { kind: "integration", error: { code: "invalid_credential" } },
    });
    const expired = gatewayFor(() => json(404, { error: { code: "IR_37" } }));
    expect(await expired.gateway.retrieveSession()).toMatchObject({
      ok: false,
      error: { kind: "error", error: { code: "session_expired" } },
    });
  });
});

describe("what the v2 caller never sends", () => {
  const clientSecret = "cs_v2_marker";

  it("keeps the client secret and the profile out of every URL, body and header but the token", async () => {
    const { gateway, requests } = gatewayFor((request) =>
      json(
        200,
        request.method === "POST"
          ? tokenizedBody()
          : request.url.endsWith("list-payment-methods")
            ? listBody()
            : sessionBody(),
      ),
    );
    await gateway.retrieveSession({ isSingleAttempt: true });
    await gateway.listMethods();
    await gateway.tokenize({ card: CARD, acceptance: { userAgent: "UA" } });

    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(request.url).not.toContain(clientSecret);
      expect(request.url).not.toContain("?");
      expect(request.body ?? "").not.toContain(clientSecret);
      expect(Object.keys(request.headers).map((name) => name.toLowerCase())).toEqual(
        expect.not.arrayContaining([
          "api-key",
          "x-profile-id",
          "x-client-source",
          "x-client-version",
        ]),
      );
      // The token is the Authorization header and nothing else (it holds the secret, base64 encoded).
      for (const [name, value] of Object.entries(request.headers)) {
        if (name !== "Authorization") expect(value).not.toContain(SESSION_TOKEN);
      }
    }
  });

  it("encodes the session id in the path, whatever it holds", async () => {
    const credential: PaymentMethodSessionCredential = {
      type: "paymentMethodSession",
      resource: { kind: "paymentMethodSession", id: "../x?a=1#b%2f" },
      token: markSensitive(SESSION_TOKEN),
    };
    const { gateway, requests } = gatewayFor(() => json(200, sessionBody()), { credential });
    await gateway.retrieveSession({ isSingleAttempt: true });
    expect(requests[0]?.url).toBe(
      "https://api.example.test/v2/payment-method-sessions/..%2Fx%3Fa%3D1%23b%252f",
    );
  });
});
