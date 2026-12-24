// The wallet side of a real session engine over a fake HttpPort: E3 is lazy and counted, the sheet total comes from E5, and
// an authorization becomes the confirm body the backend expects (wire fields read from api_models payments.rs).
import { describe, expect, it } from "vitest";

import sample from "../../api/readers/session-tokens/session-tokens.fixtures.json" with { type: "json" };
import { markSensitive } from "../../lib/brand.js";
import type { HttpRequest, HttpResponse } from "../../ports/http.js";
import type { Logger } from "../../telemetry/logger.js";
import { createSessionEngine, type SessionEngine } from "./create-session-engine.js";
import { SDK_CONFIG_BODY } from "../../api/readers/sdk-config.fixtures.js";
import type { ApplePayAuthorization } from "../wallets/apple-pay/apple-authorization.js";
import type { GooglePayAuthorization } from "../wallets/google-pay/google-authorization.js";
import type { SheetOptions } from "../wallets/flow/wallet-sheet.js";
import { fakeClock, flush } from "../wallets/flow/wallets.fixtures.js";

const API = "https://api.example.test";
const pathOf = (url: string): string => url.slice(API.length).split("?")[0] ?? "";

const json = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

const OWNER = "link-1";
const OPTIONS: SheetOptions = {
  labels: { total: "Total", subtotal: "Subtotal", shipping: "Shipping", tax: "Tax" },
};

// Customer data that may appear only in the confirm body.
const AUTHORIZATION: GooglePayAuthorization = {
  paymentMethodData: {
    type: "CARD",
    description: "Visa •••• 1111",
    info: {
      cardNetwork: "VISA",
      cardDetails: "1111",
      billingAddress: { name: "Sentinel Jane", address1: "1 Sentinel Way", countryCode: "US" },
    },
    tokenizationData: { type: "PAYMENT_GATEWAY", token: "tok_SENTINEL" },
  },
  email: "sentinel.jane@example.test",
};

const APPLE_AUTHORIZATION: ApplePayAuthorization = {
  paymentData: '{"version":"EC_v1","data":"tok_SENTINEL"}',
  paymentMethod: { displayName: "Visa 1111", network: "Visa", type: "debit" },
  transactionIdentifier: "txn_1",
  billingContact: { givenName: "Sentinel", addressLines: ["1 Sentinel Way"] },
  shippingContact: { emailAddress: "sentinel.jane@example.test" },
};

const PAYMENT = {
  payment_id: "pay_123",
  status: "requires_confirmation",
  amount: 6540,
  net_amount: 6540,
  currency: "USD",
};

const e1Body = {
  payment_methods_enabled: [
    {
      payment_method: "card",
      payment_method_type: "credit",
      card_networks: ["Visa"],
      customer_acceptance_support: "supported",
    },
    {
      payment_method: "wallet",
      payment_method_type: "google_pay",
      payment_experience: ["invoke_sdk_client"],
      customer_acceptance_support: "unsupported",
    },
    {
      payment_method: "wallet",
      payment_method_type: "apple_pay",
      payment_experience: ["invoke_sdk_client"],
      customer_acceptance_support: "unsupported",
    },
  ],
  intent_data: {
    payment_id: "pay_123",
    status: "requires_payment_method",
    amount: 6540,
    currency: "USD",
    return_url: "https://merchant.test/return",
  },
};

async function start(
  over: {
    e5?: object;
    walletEnvironment?: "production" | "test";
    publishableKey?: string;
  } = {},
) {
  const requests: HttpRequest[] = [];
  const logs: { name: string; attributes: unknown }[] = [];
  const logger: Logger = {
    log: (name, attributes) => {
      logs.push({ name, attributes });
    },
    flush: () => undefined,
    destroy: () => undefined,
  };
  const clock = fakeClock(1_700_000_000_000);
  const created = await createSessionEngine({
    publishableKey: over.publishableKey ?? "pk_snd_123",
    credential: { clientSecret: "pay_123_secret_abc" }, // gitleaks:allow
    apiBaseUrl: API,
    locale: "en",
    client: {
      version: "0.0.0",
      source: "hyperswitch-web",
      platform: "web",
      hostOrigin: "https://shop.example.test",
    },
    ports: {
      http: {
        send: (request) => {
          const pathname = pathOf(request.url);
          if (pathname.includes("/v1/sdk/configs/"))
            return Promise.resolve(json(200, SDK_CONFIG_BODY));
          requests.push(request);
          if (pathname === "/payments/session_tokens") return Promise.resolve(json(200, sample));
          if (pathname === "/payments/pay_123/client") return Promise.resolve(json(200, e1Body));
          if (pathname === "/payments/pay_123/confirm") {
            return Promise.resolve(json(200, { ...PAYMENT, status: "succeeded" }));
          }
          return Promise.resolve(json(200, { ...PAYMENT, ...over.e5 }));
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
    nextId: (() => {
      let count = 0;
      return () => `id-${(count += 1)}`;
    })(),
    logger,
    ...(over.walletEnvironment && { walletEnvironment: over.walletEnvironment }),
  });
  if (!created.ok) throw new Error("expected the engine to load");
  const engine: SessionEngine = created.value;
  const sent = (path: string) => requests.filter((request) => pathOf(request.url) === path);
  return { engine, requests, logs, sent };
}

describe("a session engine's wallets", () => {
  it("makes no wallet call for a card-only page, not even on refresh", async () => {
    const { engine, sent } = await start();
    await engine.refresh();
    expect(sent("/payments/session_tokens")).toHaveLength(0);
    engine.destroy();
  });

  it("asks E3 once for the wallets named, with the merchant's domain, and reads the payment beside it", async () => {
    const { engine, sent } = await start();
    engine.wallets.prepare(["google_pay"]);
    engine.wallets.prepare(["google_pay"]);
    await flush();
    const [e3] = sent("/payments/session_tokens");
    expect(sent("/payments/session_tokens")).toHaveLength(1);
    expect(JSON.parse(e3?.body ?? "{}")).toMatchObject({
      payment_id: "pay_123",
      wallets: ["google_pay"],
    });
    expect(e3?.headers["x-merchant-domain"]).toBe("shop.example.test");
    expect(sent("/payments/pay_123").filter((request) => request.method === "GET")).toHaveLength(1);
    engine.destroy();
  });

  it("builds the sheet with the backend's charge total and Google's test environment", async () => {
    const { engine } = await start({
      e5: { shipping_cost: 500, order_tax_amount: 120, net_amount: 7160 },
    });
    engine.wallets.prepare(["google_pay"]);
    await flush();
    const result = await engine.wallets.sheet("google_pay", OPTIONS, OWNER);
    expect(result).toMatchObject({
      status: "ready",
      sheet: {
        environment: "TEST",
        request: {
          transactionInfo: { totalPrice: "71.60" },
          callbackIntents: ["PAYMENT_AUTHORIZATION"],
        },
      },
    });
    engine.destroy();
  });

  it.each([
    { walletEnvironment: undefined, environment: "TEST" },
    { walletEnvironment: "production", environment: "PRODUCTION" },
  ] as const)(
    "opens a live key's sheet in $environment when the build says $walletEnvironment",
    async ({ walletEnvironment, environment }) => {
      const { engine } = await start({
        publishableKey: "pk_prd_123",
        ...(walletEnvironment && { walletEnvironment }),
      });
      engine.wallets.prepare(["google_pay"]);
      await flush();
      expect(await engine.wallets.sheet("google_pay", OPTIONS, OWNER)).toMatchObject({
        sheet: { environment },
      });
      engine.destroy();
    },
  );

  it("fails closed on a surcharge", async () => {
    const { engine } = await start({
      e5: { net_amount: 6740, surcharge_details: { surcharge_amount: 200 } },
    });
    engine.wallets.prepare(["google_pay"]);
    await flush();
    expect(await engine.wallets.sheet("google_pay", OPTIONS, OWNER)).toEqual({
      status: "unavailable",
      reason: "surcharge",
    });
    engine.destroy();
  });

  it("reads E3 and E5 again after a refresh, only because a wallet asked", async () => {
    const { engine, sent } = await start();
    engine.wallets.prepare(["google_pay"]);
    await flush();
    let changes = 0;
    engine.wallets.subscribe(() => {
      changes += 1;
    });
    await engine.refresh();
    await flush();
    expect(sent("/payments/session_tokens")).toHaveLength(2);
    expect(changes).toBeGreaterThan(0);
    expect(await engine.wallets.sheet("google_pay", OPTIONS, OWNER)).toMatchObject({
      status: "ready",
    });
    engine.destroy();
  });

  it("confirms with the token, the connector it was created for and the contacts the form lists", async () => {
    const { engine, sent, logs } = await start();
    engine.wallets.prepare(["google_pay"]);
    await flush();
    const result = await engine.wallets.sheet("google_pay", OPTIONS, OWNER);
    if (result.status !== "ready") throw new Error("expected a sheet");
    const replies: unknown[] = [];
    engine.wallets.openSheet(result.sheet.id, OWNER);
    const outcome = await engine.wallets.authorize(
      {
        wallet: "google_pay",
        sheetId: result.sheet.id,
        owner: OWNER,
        authorization: markSensitive(AUTHORIZATION),
      },
      {
        reply: (completion) => replies.push(completion),
        signal: new AbortController().signal,
        flow: () => undefined,
        held: () => undefined,
      },
    );
    expect(outcome).toMatchObject({ kind: "result", result: { status: "succeeded" } });
    expect(replies).toEqual([{ transactionState: "SUCCESS" }]);
    const [confirm] = sent("/payments/pay_123/confirm");
    expect(confirm?.headers["X-Payment-Confirm-Source"]).toBe("sdk");
    // The mock-free fact check: the body shape of api_models `GooglePayWalletData` plus the `connector` list.
    expect(JSON.parse(confirm?.body ?? "{}")).toMatchObject({
      payment_method: "wallet",
      payment_method_type: "google_pay",
      connector: ["stripe"],
      return_url: "https://merchant.test/return",
      payment_method_data: {
        wallet: {
          google_pay: {
            type: "CARD",
            description: "Visa •••• 1111",
            info: { card_network: "VISA", card_details: "1111" },
            tokenization_data: { type: "PAYMENT_GATEWAY", token: "tok_SENTINEL" },
          },
        },
      },
    });
    expect(engine.snapshot.getState().state).toBe("completed");
    // No customer value anywhere but the confirm body.
    const text = JSON.stringify([logs, replies, outcome]);
    for (const sentinel of [
      "tok_SENTINEL",
      "sentinel.jane@example.test",
      "1 Sentinel Way",
      "Sentinel Jane",
    ]) {
      expect(text).not.toContain(sentinel);
    }
    engine.destroy();
  });

  it("refuses a merchant confirm while the sheet is open, and lets it through once closed", async () => {
    const { engine } = await start();
    engine.wallets.prepare(["google_pay"]);
    await flush();
    const result = await engine.wallets.sheet("google_pay", OPTIONS, OWNER);
    if (result.status !== "ready") throw new Error("expected a sheet");
    engine.wallets.openSheet(result.sheet.id, OWNER);
    await expect(engine.confirm()).rejects.toMatchObject({ code: "flow_in_progress" });
    engine.wallets.closeSheet(result.sheet.id, OWNER, "cancelled");
    await expect(engine.confirm()).rejects.toMatchObject({ code: "unknown_payment_method" });
    engine.destroy();
  });

  it("pays with Apple Pay: a fresh merchant session at the click, then the token and contacts the backend expects", async () => {
    const { engine, sent, logs } = await start();
    engine.wallets.prepare(["apple_pay"]);
    await flush();
    const result = await engine.wallets.sheet("apple_pay", OPTIONS, OWNER);
    if (result.status !== "ready" || result.sheet.wallet !== "apple_pay") {
      throw new Error("expected an Apple Pay sheet");
    }
    expect(result.sheet.request).toMatchObject({ total: { amount: "65.40" } });
    expect(sent("/payments/session_tokens")).toHaveLength(1);
    // The click's own E3 call: one more, for Apple only, with the merchant's host.
    const session = await engine.wallets.merchantSession(
      result.sheet.id,
      OWNER,
      new AbortController().signal,
    );
    expect(session).toMatchObject({ kind: "session", merchantSession: { nonce: "mock_nonce" } });
    const e3 = sent("/payments/session_tokens");
    expect(e3).toHaveLength(2);
    expect(JSON.parse(e3[1]?.body ?? "{}")).toMatchObject({ wallets: ["apple_pay"] });
    expect(e3[1]?.headers["x-merchant-domain"]).toBe("shop.example.test");
    expect(JSON.stringify(logs)).not.toContain("mock_nonce");

    engine.wallets.openSheet(result.sheet.id, OWNER);
    const replies: unknown[] = [];
    const outcome = await engine.wallets.authorize(
      {
        wallet: "apple_pay",
        sheetId: result.sheet.id,
        owner: OWNER,
        authorization: markSensitive(APPLE_AUTHORIZATION),
      },
      {
        reply: (completion) => replies.push(completion),
        signal: new AbortController().signal,
        flow: () => undefined,
        held: () => undefined,
      },
    );
    expect(outcome).toMatchObject({ kind: "result", result: { status: "succeeded" } });
    expect(replies).toEqual([{ status: "success" }]);
    const [confirm] = sent("/payments/pay_123/confirm");
    // The mock-free fact check: the body shape of api_models `ApplePayWalletData` plus the `connector` list.
    expect(JSON.parse(confirm?.body ?? "{}")).toMatchObject({
      payment_method: "wallet",
      payment_method_type: "apple_pay",
      connector: ["stripe"],
      payment_method_data: {
        wallet: {
          apple_pay: {
            payment_data: "eyJ2ZXJzaW9uIjoiRUNfdjEiLCJkYXRhIjoidG9rX1NFTlRJTkVMIn0=",
            payment_method: { display_name: "Visa 1111", network: "Visa", type: "debit" },
            transaction_identifier: "txn_1",
          },
        },
      },
    });
    // One variant only.
    expect(JSON.parse(confirm?.body ?? "{}")).not.toHaveProperty(
      "payment_method_data.wallet.google_pay",
    );
    expect(engine.snapshot.getState().state).toBe("completed");
    const text = JSON.stringify([logs, replies, outcome]);
    for (const sentinel of ["tok_SENTINEL", "sentinel.jane@example.test", "1 Sentinel Way"]) {
      expect(text).not.toContain(sentinel);
    }
    engine.destroy();
  });

  describe("single flight", () => {
    async function opened(options: SheetOptions = OPTIONS) {
      const harness = await start();
      harness.engine.wallets.prepare(["google_pay"]);
      await flush();
      const result = await harness.engine.wallets.sheet("google_pay", options, OWNER);
      if (result.status !== "ready") throw new Error("expected a sheet");
      return { ...harness, id: result.sheet.id };
    }

    it("refuses a refresh while a sheet is open, and takes it once the sheet is closed", async () => {
      const { engine, id } = await opened();
      engine.wallets.openSheet(id, OWNER);
      await expect(engine.refresh()).rejects.toMatchObject({ code: "flow_in_progress" });
      expect(engine.snapshot.getState().state).toBe("ready");
      engine.wallets.closeSheet(id, OWNER, "cancelled");
      expect(await engine.refresh()).toEqual({});
      engine.destroy();
    });

    it("refuses a refresh and a merchant confirm while an authorization is held, and ends the hold at destroy", async () => {
      const { engine, id } = await opened({ ...OPTIONS, confirmation: "manual" });
      engine.wallets.openSheet(id, OWNER);
      const held: string[] = [];
      const running = engine.wallets.authorize(
        {
          wallet: "google_pay",
          sheetId: id,
          owner: OWNER,
          authorization: markSensitive(AUTHORIZATION),
        },
        {
          reply: () => undefined,
          signal: new AbortController().signal,
          flow: () => undefined,
          held: (holdId) => held.push(holdId),
        },
      );
      await flush();
      expect(held).toHaveLength(1);
      await expect(engine.refresh()).rejects.toMatchObject({ code: "flow_in_progress" });
      await expect(engine.confirm()).rejects.toMatchObject({ code: "flow_in_progress" });
      expect(engine.wallets.busy.getState()).toBe(true);
      engine.destroy();
      expect(await running).toMatchObject({ kind: "refused" });
      expect(engine.wallets.busy.getState()).toBe(true);
    });

    it("tells the wallet buttons when a sheet, a confirm or an ended session keeps them out", async () => {
      const { engine, id } = await opened();
      const busy: boolean[] = [];
      engine.wallets.busy.subscribe((isBusy) => {
        busy.push(isBusy);
      });
      expect(engine.wallets.busy.getState()).toBe(false);
      engine.wallets.openSheet(id, OWNER);
      engine.wallets.closeSheet(id, OWNER, "cancelled");
      expect(busy).toEqual([true, false]);
      engine.destroy();
      expect(engine.wallets.busy.getState()).toBe(true);
      expect(engine.wallets.startRefusal("confirm")).toBe("destroyed");
    });

    it("refuses an order and a merchant session for a session that cannot start, as an authorization is", async () => {
      const { engine, id } = await opened();
      engine.destroy();
      expect(
        await engine.wallets.merchantSession(id, OWNER, new AbortController().signal),
      ).toMatchObject({
        kind: "refused",
        error: { code: "wallet_unavailable", isRetryable: false },
      });
      expect(
        await engine.wallets.createOrder(id, OWNER, new AbortController().signal),
      ).toMatchObject({
        kind: "refused",
        error: { code: "wallet_unavailable", isRetryable: false },
      });
    });
  });
});
