// Tests for createApiClient: headers, secret placement, retry rules and transport errors.
import { describe, expect, it } from "vitest";

import type { HttpRequest, HttpResponse } from "../../ports/http.js";
import { parseCredential } from "../credential.js";
import { ApiTransportError, createApiClient } from "./api-client.js";

// base64 of: publishable_key=pk_snd_123,profile_id=pro_1,client_secret=pay_123_secret_abc,payment_id=pay_123
const SDK_TOKEN =
  "cHVibGlzaGFibGVfa2V5PXBrX3NuZF8xMjMscHJvZmlsZV9pZD1wcm9fMSxjbGllbnRfc2VjcmV0PXBheV8xMjNfc2VjcmV0X2FiYyxwYXltZW50X2lkPXBheV8xMjM=";
const CLIENT_SECRET = "pay_123_secret_abc"; // gitleaks:allow

function clientFor(
  respond: (request: HttpRequest, attempt: number) => HttpResponse | Error,
  credentialInput: { clientSecret: string } | { sdkAuthorization: string } = {
    clientSecret: CLIENT_SECRET,
  },
  browserName?: string,
): { client: ReturnType<typeof createApiClient>; requests: HttpRequest[] } {
  const requests: HttpRequest[] = [];
  const client = createApiClient({
    baseUrl: "https://api.example.test/",
    publishableKey: "pk_snd_123",
    credential: parseCredential(credentialInput, { publishableKey: "pk_snd_123" }),
    client: {
      version: "1.2.3",
      source: "hyperswitch-web",
      platform: "web",
      locale: "fr",
      browserName,
    },
    ports: {
      http: {
        send: (request) => {
          requests.push(request);
          const result = respond(request, requests.length);
          return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
        },
      },
      clock: {
        now: () => 0,
        // Backoff waits (under 1s) fire at once; request timeouts never fire.
        setTimeout: (callback, ms) => {
          if (ms < 1000) void Promise.resolve().then(callback);
          return 0;
        },
        clearTimeout: () => undefined,
      },
    },
    nextId: () => "req-1",
  });
  return { client, requests };
}

const reply = (status: number, body: unknown = {}, headers = {}): HttpResponse => ({
  status,
  headers,
  body: JSON.stringify(body),
});

describe("createApiClient headers", () => {
  it("sends the client headers, the api-key and a request id", async () => {
    const { client, requests } = clientFor(
      () => reply(200),
      { clientSecret: CLIENT_SECRET },
      "chrome",
    );
    await client.send("paymentMethodList", { payment_id: "pay_123" });
    expect(requests[0]?.headers).toEqual({
      "X-Client-Version": "1.2.3",
      "X-Client-Source": "hyperswitch-web",
      "x-client-platform": "web",
      "Accept-Language": "fr",
      "x-browser-name": "chrome",
      "api-key": "pk_snd_123",
      "X-Request-Id": "req-1",
    });
  });

  it("omits the browser name when unknown", async () => {
    const { client, requests } = clientFor(() => reply(200));
    await client.send("paymentMethodList", { payment_id: "pay_123" });
    expect(Object.hasOwn(requests[0]?.headers ?? {}, "x-browser-name")).toBe(false);
  });

  it("sends Authorization instead of api-key for an sdkAuthorization credential", async () => {
    const { client, requests } = clientFor(() => reply(200), { sdkAuthorization: SDK_TOKEN });
    await client.send("paymentMethodList", { payment_id: "pay_123" });
    expect(requests[0]?.headers["Authorization"]).toBe(SDK_TOKEN);
    expect(Object.hasOwn(requests[0]?.headers ?? {}, "api-key")).toBe(false);
  });

  it("adds the content type and merges call headers on a POST", async () => {
    const { client, requests } = clientFor(() => reply(200));
    await client.send(
      "confirmPayment",
      { payment_id: "pay_123" },
      { body: { a: 1 }, headers: { "X-Payment-Confirm-Source": "sdk" } },
    );
    expect(requests[0]).toMatchObject({
      method: "POST",
      url: "https://api.example.test/payments/pay_123/confirm",
      headers: { "Content-Type": "application/json", "X-Payment-Confirm-Source": "sdk" },
    });
    expect(JSON.parse(requests[0]?.body ?? "")).toEqual({ a: 1, client_secret: CLIENT_SECRET });
  });
});

describe("createApiClient retry", () => {
  it("puts the client secret in the query of a GET and retries a 500 until it succeeds", async () => {
    const { client, requests } = clientFor((...[, attempt]) =>
      attempt < 3 ? reply(500) : reply(200, { ok: true }, { "x-request-id": "srv-1" }),
    );
    const response = await client.send(
      "retrievePayment",
      { payment_id: "pay_123" },
      {
        query: { force_sync: "true" },
      },
    );
    expect(requests).toHaveLength(3);
    expect(requests[0]?.url).toBe(
      `https://api.example.test/payments/pay_123?force_sync=true&client_secret=${CLIENT_SECRET}`,
    );
    expect(response).toMatchObject({ status: 200, body: { ok: true }, requestId: "srv-1" });
  });

  it("sends a GET once, even on 500, for a caller on a deadline", async () => {
    const { client, requests } = clientFor(() => reply(500));
    const response = await client.send(
      "retrievePayment",
      { payment_id: "pay_123" },
      { isSingleAttempt: true },
    );
    expect(requests).toHaveLength(1);
    expect(response.status).toBe(500);
  });

  it("returns the last 5xx response after exhausting attempts", async () => {
    const { client, requests } = clientFor(() => reply(503, { error: 1 }));
    const response = await client.send("retrievePayment", { payment_id: "pay_123" });
    expect(requests).toHaveLength(3);
    expect(response).toMatchObject({ status: 503, requestId: "req-1" });
  });

  it("does not retry a 4xx", async () => {
    const { client, requests } = clientFor(() => reply(404));
    const response = await client.send("retrievePayment", { payment_id: "pay_123" });
    expect(requests).toHaveLength(1);
    expect(response.status).toBe(404);
  });

  it("never retries a POST, even on 500", async () => {
    const { client, requests } = clientFor(() => reply(500));
    const response = await client.send("confirmPayment", { payment_id: "pay_123" }, { body: {} });
    expect(requests).toHaveLength(1);
    expect(response.status).toBe(500);
  });

  it("throws a network ApiTransportError after retrying a failing GET", async () => {
    const { client, requests } = clientFor(() => new Error("offline"));
    await expect(client.send("retrievePayment", { payment_id: "pay_123" })).rejects.toMatchObject({
      name: "ApiTransportError",
      reason: "network",
      message: "Network request failed",
    });
    expect(requests).toHaveLength(3);
  });

  it("throws an ApiTransportError for a failing POST without retry", async () => {
    const { client, requests } = clientFor(() => new Error("offline"));
    const error = await client
      .send("confirmPayment", { payment_id: "pay_123" }, { body: {} })
      .catch((caughtError: unknown) => caughtError);
    expect(error).toBeInstanceOf(ApiTransportError);
    expect(requests).toHaveLength(1);
  });
});
