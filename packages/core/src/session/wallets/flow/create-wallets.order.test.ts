// Tests for PayPal in the engine's wallet side: when the wallet is available, the order its button asks for (E9) and the
// single flight around it, and the authorization that confirms with the controller's own order id.
import { describe, expect, it } from "vitest";

import type { ApiFailure } from "../../../api/failures/map-api-failure.js";
import { toOpError } from "../../../api/failures/map-api-failure.js";
import type { PostSessionTokens } from "../../../api/readers/session-tokens/post-session-tokens.js";
import { spec } from "../../../forms/forms.fixtures.js";
import { err, ok } from "../../../lib/result.js";
import { markSensitive, revealSensitive } from "../../../lib/brand.js";
import { createWallets, type Wallets } from "./create-wallets.js";
import { RECHECK_TIMEOUT_MS } from "./run-wallet-flow.js";
import type { SheetOptions } from "./wallet-sheet.js";
import {
  createConfirmFixture,
  deferred,
  type FixtureOptions,
  flush,
  transportFailure,
} from "./wallets.fixtures.js";
import {
  paymentUpdate,
  paypalEntryBody,
  postedOrder,
  tokensOf,
} from "../sheet/wallet-entries.fixtures.js";

// How long an order may take, and how many one sheet may make.
const ORDER_TIMEOUT_MS = 20_000;
const MAX_ORDERS_PER_SHEET = 3;

const LABELS = { total: "Total", subtotal: "Subtotal", shipping: "Shipping", tax: "Tax" };
const OPTIONS: SheetOptions = { labels: LABELS };
const MANUAL: SheetOptions = { labels: LABELS, confirmation: "manual" };

async function ready(
  over: FixtureOptions & {
    entry?: object;
    walletEnvironment?: "production" | "test";
    publishableKey?: string;
  } = {},
) {
  const fixture = createConfirmFixture({
    postSessionTokens: () => Promise.resolve(postedOrder()),
    ...over,
    loadSessionTokens:
      over.loadSessionTokens ??
      (() => Promise.resolve(ok(tokensOf({ ...paypalEntryBody, ...over.entry })))),
  });
  // The session's state can change after the sheet was issued: `setState` moves it.
  let state = over.state ?? "ready";
  const snapshot = {
    ...fixture.confirm.snapshot,
    getState: () => ({ ...fixture.confirm.snapshot.getState(), state }),
  };
  const confirm = { ...fixture.confirm, snapshot };
  const wallets = createWallets({
    confirm,
    sheets: fixture.sheets,
    publishableKey: over.publishableKey ?? "pk_snd_123",
    walletEnvironment: over.walletEnvironment ?? "test",
  });
  wallets.prepare(["paypal"]);
  await flush();
  return {
    ...fixture,
    wallets,
    isOccupied: () => fixture.sheets.isOccupied(),
    setState: (next: typeof state) => {
      state = next;
      fixture.setPhase(next);
    },
  };
}

// A call that ends when its signal aborts, as the real gateway does.
const hangs = (signal: AbortSignal | undefined) =>
  new Promise<ReturnType<typeof transportFailure>>((resolve) => {
    signal?.addEventListener("abort", () => {
      resolve(transportFailure());
    });
  });

async function issuedSheet(wallets: Wallets, options: SheetOptions = OPTIONS) {
  const result = await wallets.sheet("paypal", options, OWNER);
  if (result.status !== "ready" || result.sheet.wallet !== "paypal") {
    throw new Error("expected a PayPal sheet");
  }
  return result.sheet;
}

const port = () => {
  const replies: unknown[] = [];
  return {
    replies,
    reply: (completion: unknown) => replies.push(completion),
    signal: new AbortController().signal,
    flow: () => undefined,
    held: () => undefined,
  };
};

const authorization = (orderId: string) => ({
  wallet: "paypal" as const,
  authorization: markSensitive({ orderId }),
});

const orderOf = (result: Awaited<ReturnType<Wallets["createOrder"]>>): string => {
  if (result.kind !== "order") throw new Error(`expected an order, got ${result.error.code}`);
  return revealSensitive(result.orderId);
};

const refusalOf = (result: Awaited<ReturnType<Wallets["createOrder"]>>): string =>
  result.kind === "refused" ? result.error.code : "order";

const link = () => new AbortController();
const OWNER = "link-1";

describe("PayPal sheet", () => {
  it("is ready without a price, a contact or a connector name in the page's sheet", async () => {
    const { wallets, logs } = await ready();
    const sheet = await issuedSheet(wallets);
    expect(sheet).toMatchObject({
      wallet: "paypal",
      environment: "TEST",
      currency: "USD",
      contacts: { email: false, phone: false, billingAddress: false, shippingAddress: false },
    });
    expect(JSON.stringify(logs)).not.toContain(sheet.clientId);
  });

  it("is live only for a production build with a production key, like every wallet", async () => {
    const sandbox = await ready({ walletEnvironment: "production" });
    expect(await issuedSheet(sandbox.wallets)).toMatchObject({ environment: "TEST" });
    const live = await ready({ walletEnvironment: "production", publishableKey: "pk_prd_123" });
    expect(await issuedSheet(live.wallets)).toMatchObject({ environment: "PRODUCTION" });
  });

  it("is unavailable for a Braintree-style entry, which confirms with a client token", async () => {
    const braintree = { ...paypalEntryBody, sdk_next_action: { next_action: "confirm" } };
    const { wallets } = await ready({ entry: braintree });
    expect(await wallets.sheet("paypal", OPTIONS, OWNER)).toEqual({
      status: "unavailable",
      reason: "no_entry",
    });
  });

  it("is unavailable when the payment has order tax, with a stable reason", async () => {
    const taxed = paymentUpdate({ orderTaxAmount: 120, netAmount: 6660 });
    const { wallets } = await ready({ retrievePayment: () => Promise.resolve(ok(taxed)) });
    expect(await wallets.sheet("paypal", OPTIONS, OWNER)).toEqual({
      status: "unavailable",
      reason: "tax_unsupported",
    });
  });

  it("is unavailable when a surcharge applies", async () => {
    const surcharged = paymentUpdate({ surchargeAmount: 100, netAmount: 6640 });
    const { wallets } = await ready({ retrievePayment: () => Promise.resolve(ok(surcharged)) });
    expect(await wallets.sheet("paypal", OPTIONS, OWNER)).toEqual({
      status: "unavailable",
      reason: "surcharge",
    });
  });

  it("is unavailable in another currency than the payment's", async () => {
    const { wallets } = await ready({ entry: { currency: "EUR" } });
    expect(await wallets.sheet("paypal", OPTIONS, OWNER)).toEqual({
      status: "unavailable",
      reason: "currency_mismatch",
    });
  });

  it.each([
    ["email", { email: true }],
    ["a billing address", { billingAddress: true }],
    ["a shipping address", { shippingAddress: true }],
  ])("is unavailable when collect asks for %s", async (...[, collect]) => {
    const { wallets } = await ready();
    expect(await wallets.sheet("paypal", { ...OPTIONS, collect }, OWNER)).toEqual({
      status: "unavailable",
      reason: "contact_not_collectable",
    });
  });

  it("is available when collect asks for nothing", async () => {
    const { wallets } = await ready();
    const result = await wallets.sheet(
      "paypal",
      {
        ...OPTIONS,
        collect: { email: false, billingAddress: false, shippingAddress: false },
      },
      OWNER,
    );
    expect(result.status).toBe("ready");
  });

  it("is unavailable when the form needs a contact the page cannot give", async () => {
    const { wallets } = await ready({ fieldSpecs: [spec("billing.address.line1")] });
    expect(await wallets.sheet("paypal", OPTIONS, OWNER)).toEqual({
      status: "unavailable",
      reason: "contact_not_collectable",
    });
  });
});

describe("createOrder", () => {
  it("asks E5 and then E9 once, takes the lock and returns the order id for the page", async () => {
    const { wallets, isOccupied, retrieveCalls, postCalls, logs } = await ready();
    const sheet = await issuedSheet(wallets);
    const running = wallets.createOrder(sheet.id, OWNER, link().signal);
    expect(isOccupied()).toBe(true);
    expect(orderOf(await running)).toBe("ORDER_1");
    // The first read is the slot's own (the sheet's amount); the second one is the order's.
    expect(retrieveCalls.at(-1)).toEqual({ forceSync: false, isSingleAttempt: true });
    expect(retrieveCalls).toHaveLength(2);
    expect(postCalls).toEqual([{ wallet: "paypal" }]);
    expect(isOccupied()).toBe(true);
    const order = logs.find((log) => log.name === "wallet.order");
    expect(order?.attributes).toEqual({ "openpurchase.wallet.type": "paypal", outcome: "ok" });
    expect(JSON.stringify(logs)).not.toContain("ORDER_1");
  });

  it("refuses an unknown sheet and one from before a refresh, calling nothing", async () => {
    const { wallets, postCalls } = await ready();
    expect(refusalOf(await wallets.createOrder("unknown", OWNER, link().signal))).toBe(
      "wallet_amount_mismatch",
    );
    const sheet = await issuedSheet(wallets);
    wallets.restart();
    expect(refusalOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe(
      "wallet_amount_mismatch",
    );
    expect(postCalls).toEqual([]);
  });

  it("refuses a wallet that creates no order", async () => {
    const google = createConfirmFixture();
    const wallets = createWallets({
      confirm: google.confirm,
      sheets: google.sheets,
      publishableKey: "pk_snd_123",
      walletEnvironment: "test",
    });
    wallets.prepare(["google_pay"]);
    await flush();
    const result = await wallets.sheet("google_pay", OPTIONS, OWNER);
    if (result.status !== "ready") throw new Error("expected a Google sheet");
    expect(refusalOf(await wallets.createOrder(result.sheet.id, OWNER, link().signal))).toBe(
      "wallet_unavailable",
    );
    expect(google.sheets.isOccupied()).toBe(false);
  });

  it("refuses for a session that ended, while a card confirm runs or an approval is held", async () => {
    const ended = await ready();
    const endedSheet = await issuedSheet(ended.wallets);
    ended.setState("expired");
    expect(refusalOf(await ended.wallets.createOrder(endedSheet.id, OWNER, link().signal))).toBe(
      "session_expired",
    );
    const completed = await ready();
    const completedSheet = await issuedSheet(completed.wallets);
    completed.setState("completed");
    expect(
      refusalOf(await completed.wallets.createOrder(completedSheet.id, OWNER, link().signal)),
    ).toBe("session_completed");
    const busy = await ready();
    const busySheet = await issuedSheet(busy.wallets);
    busy.setState("busy");
    expect(refusalOf(await busy.wallets.createOrder(busySheet.id, OWNER, link().signal))).toBe(
      "wallet_unavailable",
    );
    expect(busy.postCalls).toEqual([]);
    expect(busy.isOccupied()).toBe(false);
  });

  describe("the amount", () => {
    it("is read again before E9, and a changed amount refuses with no E9 and no lock", async () => {
      let amount = 6540;
      const { wallets, postCalls, isOccupied } = await ready({
        retrievePayment: () => Promise.resolve(ok(paymentUpdate({ amount, netAmount: amount }))),
      });
      const sheet = await issuedSheet(wallets);
      amount = 7000;
      expect(refusalOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe(
        "wallet_amount_mismatch",
      );
      expect(postCalls).toEqual([]);
      expect(isOccupied()).toBe(false);
    });

    it("is refused when tax appeared after the sheet, even if the total still adds up", async () => {
      let isTaxed = false;
      const { wallets, postCalls } = await ready({
        retrievePayment: () =>
          Promise.resolve(
            ok(isTaxed ? paymentUpdate({ orderTaxAmount: 120, netAmount: 6660 }) : paymentUpdate()),
          ),
      });
      const sheet = await issuedSheet(wallets);
      isTaxed = true;
      expect(refusalOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe(
        "wallet_amount_mismatch",
      );
      expect(postCalls).toEqual([]);
    });

    it("is refused when E5 fails, with that failure's own code, and nothing is ordered", async () => {
      let isFailing = false;
      const { wallets, postCalls } = await ready({
        retrievePayment: () =>
          Promise.resolve(isFailing ? transportFailure() : ok(paymentUpdate())),
      });
      const sheet = await issuedSheet(wallets);
      isFailing = true;
      expect(refusalOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe(
        "network_timeout",
      );
      expect(postCalls).toEqual([]);
    });
  });

  describe("E9's answer", () => {
    it("is wallet_setup_failed for a 200 with no order id, and releases the lock", async () => {
      const { wallets, isOccupied, logs } = await ready({
        postSessionTokens: () =>
          Promise.resolve(ok<PostSessionTokens>({ status: "requires_confirmation" })),
      });
      const sheet = await issuedSheet(wallets);
      const result = await wallets.createOrder(sheet.id, OWNER, link().signal);
      expect(result).toMatchObject({ kind: "refused", error: { code: "wallet_setup_failed" } });
      expect(isOccupied()).toBe(false);
      const order = logs.find((log) => log.name === "wallet.order");
      expect(order?.attributes).toMatchObject({ outcome: "wallet_setup_failed" });
    });

    it("keeps the mapped API error of a failed E9", async () => {
      const failure: ApiFailure = {
        kind: "error",
        error: toOpError("api_unexpected_response", () => "m", { isRetryable: true }),
      };
      const { wallets } = await ready({ postSessionTokens: () => Promise.resolve(err(failure)) });
      const sheet = await issuedSheet(wallets);
      expect(await wallets.createOrder(sheet.id, OWNER, link().signal)).toMatchObject({
        kind: "refused",
        error: { code: "api_unexpected_response", isRetryable: true },
      });
    });

    it("is wallet_setup_failed for a failure that is not an API error", async () => {
      const failure: ApiFailure = { kind: "reconcile", backendCode: "IR_16" };
      const { wallets } = await ready({ postSessionTokens: () => Promise.resolve(err(failure)) });
      const sheet = await issuedSheet(wallets);
      expect(refusalOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe(
        "wallet_setup_failed",
      );
    });

    it("is internal_error when the call throws, logging only the class name", async () => {
      const { wallets, logs } = await ready({
        postSessionTokens: () => Promise.reject(new TypeError("ORDER_SECRET")),
      });
      const sheet = await issuedSheet(wallets);
      expect(refusalOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe(
        "internal_error",
      );
      expect(JSON.stringify(logs)).not.toContain("ORDER_SECRET");
    });
  });

  describe("single flight", () => {
    it("refuses a second order while one is pending, and a third after the first answers", async () => {
      const first = deferred<ReturnType<typeof postedOrder>>();
      let calls = 0;
      const { wallets, postCalls } = await ready({
        postSessionTokens: () => {
          calls += 1;
          return calls === 1 ? first.promise : Promise.resolve(postedOrder({ orderId: "ORDER_2" }));
        },
      });
      const sheet = await issuedSheet(wallets);
      const running = wallets.createOrder(sheet.id, OWNER, link().signal);
      await flush();
      expect(refusalOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe(
        "wallet_unavailable",
      );
      expect(postCalls).toHaveLength(1);
      first.resolve(postedOrder());
      expect(orderOf(await running)).toBe("ORDER_1");
      // An issued order the popup never approved is replaced by a new one (the old SDK did the same).
      expect(orderOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe("ORDER_2");
    });

    it("refuses a second order while the first is approved and not yet confirmed", async () => {
      const { wallets, postCalls } = await ready();
      const sheet = await issuedSheet(wallets, MANUAL);
      expect(orderOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe("ORDER_1");
      const held: string[] = [];
      const running = wallets.authorize(
        { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
        { ...port(), held: (id) => held.push(id) },
      );
      await flush();
      expect(held).toHaveLength(1);
      expect(refusalOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe(
        "wallet_unavailable",
      );
      expect(postCalls).toHaveLength(1);
      expect(await wallets.resume(held[0] ?? "", {})).toMatchObject({ status: "succeeded" });
      await running;
    });

    it(`stops at ${MAX_ORDERS_PER_SHEET} orders per sheet, and a new sheet has its own`, async () => {
      const { wallets, postCalls } = await ready();
      const sheet = await issuedSheet(wallets);
      for (let count = 0; count < MAX_ORDERS_PER_SHEET; count += 1) {
        expect(orderOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe("ORDER_1");
      }
      expect(await wallets.createOrder(sheet.id, OWNER, link().signal)).toMatchObject({
        kind: "refused",
        error: { code: "wallet_unavailable", isRetryable: false },
      });
      expect(postCalls).toHaveLength(MAX_ORDERS_PER_SHEET);
      // One sheet at a time: the other sheet waits until this one is closed.
      const other = await issuedSheet(wallets);
      expect(refusalOf(await wallets.createOrder(other.id, OWNER, link().signal))).toBe(
        "wallet_unavailable",
      );
      wallets.closeSheet(sheet.id, OWNER, "cancelled");
      expect(orderOf(await wallets.createOrder(other.id, OWNER, link().signal))).toBe("ORDER_1");
    });

    it("does not let a refused second order release the first one's lock", async () => {
      const first = deferred<ReturnType<typeof postedOrder>>();
      const { wallets, isOccupied } = await ready({ postSessionTokens: () => first.promise });
      const sheet = await issuedSheet(wallets);
      const running = wallets.createOrder(sheet.id, OWNER, link().signal);
      await flush();
      await wallets.createOrder(sheet.id, OWNER, link().signal);
      expect(isOccupied()).toBe(true);
      first.resolve(postedOrder());
      await running;
    });

    it("does not let a cancelled order's late end release the lock of the order that replaced it", async () => {
      const answers = [
        deferred<ReturnType<typeof postedOrder>>(),
        deferred<ReturnType<typeof postedOrder>>(),
      ];
      let calls = 0;
      const { wallets, isOccupied } = await ready({
        postSessionTokens: () => answers[calls++]?.promise ?? Promise.reject(new Error("extra")),
      });
      const sheet = await issuedSheet(wallets);
      const old = wallets.createOrder(sheet.id, OWNER, link().signal);
      await flush();
      wallets.closeSheet(sheet.id, OWNER, "cancelled");
      const next = wallets.createOrder(sheet.id, OWNER, link().signal);
      await flush();
      answers[0]?.resolve(postedOrder({ orderId: "LATE_ORDER" }));
      expect(refusalOf(await old)).toBe("wallet_cancelled");
      expect(isOccupied()).toBe(true);
      answers[1]?.resolve(postedOrder());
      expect(orderOf(await next)).toBe("ORDER_1");
    });
  });

  describe("cancel, link close and time", () => {
    it("aborts E9 when the popup is cancelled and ignores the reply that arrives late", async () => {
      const late = deferred<ReturnType<typeof postedOrder>>();
      let signal: AbortSignal | undefined;
      const { wallets, isOccupied } = await withOrder(late, (given) => {
        signal = given;
      });
      const sheet = await issuedSheet(wallets);
      const running = wallets.createOrder(sheet.id, OWNER, link().signal);
      await flush();
      wallets.closeSheet(sheet.id, OWNER, "cancelled");
      expect(signal?.aborted).toBe(true);
      expect(isOccupied()).toBe(false);
      late.resolve(postedOrder({ orderId: "LATE_ORDER" }));
      expect(refusalOf(await running)).toBe("wallet_cancelled");
      // The late id was not kept: approving it is refused and confirms nothing.
      expect(
        await wallets.authorize(
          { ...authorization("LATE_ORDER"), sheetId: sheet.id, owner: OWNER },
          port(),
        ),
      ).toMatchObject({ kind: "refused", error: { code: "wallet_amount_mismatch" } });
    });

    it("aborts E9 when the page's link closes and ignores the late reply", async () => {
      const late = deferred<ReturnType<typeof postedOrder>>();
      let signal: AbortSignal | undefined;
      const { wallets } = await withOrder(late, (given) => {
        signal = given;
      });
      const sheet = await issuedSheet(wallets);
      const page = link();
      const running = wallets.createOrder(sheet.id, OWNER, page.signal);
      await flush();
      page.abort();
      expect(signal?.aborted).toBe(true);
      late.resolve(postedOrder());
      expect(refusalOf(await running)).toBe("wallet_cancelled");
      // A new order is possible (the failed one counted toward the cap).
      expect(orderOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe("ORDER_1");
    });

    it("refuses an order for a link that is already closed", async () => {
      const { wallets, postCalls } = await ready();
      const sheet = await issuedSheet(wallets);
      const page = link();
      page.abort();
      expect(refusalOf(await wallets.createOrder(sheet.id, OWNER, page.signal))).toBe(
        "wallet_cancelled",
      );
      expect(postCalls).toEqual([]);
    });

    it("has one deadline for E5 and E9 on the clock, and keeps no order after it", async () => {
      const never = deferred<ReturnType<typeof postedOrder>>();
      const { wallets, clock, isOccupied } = await withOrder(never, () => undefined);
      const sheet = await issuedSheet(wallets);
      const running = wallets.createOrder(sheet.id, OWNER, link().signal);
      await flush();
      clock.advance(ORDER_TIMEOUT_MS - 1);
      expect(isOccupied()).toBe(true);
      clock.advance(1);
      // The reply comes after the deadline.
      never.resolve(postedOrder());
      expect(refusalOf(await running)).toBe("network_timeout");
      expect(isOccupied()).toBe(false);
      expect(
        await wallets.authorize(
          { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
          port(),
        ),
      ).toMatchObject({ kind: "refused" });
    });

    it("ends with the deadline when E9 stops on its signal, as the real gateway does", async () => {
      const { wallets, clock } = await ready({
        postSessionTokens: (...[, options]) => hangs(options?.signal),
      });
      const sheet = await issuedSheet(wallets);
      const running = wallets.createOrder(sheet.id, OWNER, link().signal);
      await flush();
      clock.advance(ORDER_TIMEOUT_MS);
      expect(refusalOf(await running)).toBe("network_timeout");
    });

    it("gives E5 its own shorter limit, below the order deadline", async () => {
      let retrieveSignal: AbortSignal | undefined;
      let calls = 0;
      const { wallets, clock } = await ready({
        retrievePayment: (...[, options]) => {
          calls += 1;
          if (calls === 1) return Promise.resolve(ok(paymentUpdate()));
          retrieveSignal = options?.signal;
          return hangs(options?.signal);
        },
      });
      const sheet = await issuedSheet(wallets);
      const running = wallets.createOrder(sheet.id, OWNER, link().signal);
      await flush();
      clock.advance(RECHECK_TIMEOUT_MS);
      expect(retrieveSignal?.aborted).toBe(true);
      expect(RECHECK_TIMEOUT_MS).toBeLessThan(ORDER_TIMEOUT_MS);
      expect(refusalOf(await running)).toBe("network_timeout");
    });

    it("ends a pending order when the session's wallets are restarted or disposed", async () => {
      const late = deferred<ReturnType<typeof postedOrder>>();
      let signal: AbortSignal | undefined;
      const { wallets } = await withOrder(late, (given) => {
        signal = given;
      });
      const sheet = await issuedSheet(wallets);
      const running = wallets.createOrder(sheet.id, OWNER, link().signal);
      await flush();
      wallets.dispose();
      expect(signal?.aborted).toBe(true);
      late.resolve(postedOrder());
      expect(refusalOf(await running)).toBe("wallet_cancelled");
    });
  });
});

// A harness whose E9 waits on `answer` and tells the test which signal it was given.
function withOrder(
  answer: ReturnType<typeof deferred<ReturnType<typeof postedOrder>>>,
  seen: (signal: AbortSignal | undefined) => void,
) {
  return ready({
    postSessionTokens: (...[, options]) => {
      seen(options?.signal);
      return answer.promise;
    },
  });
}

describe("authorize with an order", () => {
  async function ordered(over: Parameters<typeof ready>[0] = {}, options = OPTIONS) {
    const harness = await ready(over);
    const sheet = await issuedSheet(harness.wallets, options);
    const orderId = orderOf(await harness.wallets.createOrder(sheet.id, OWNER, link().signal));
    return { ...harness, sheet, orderId };
  }

  it("confirms with the controller's order id as the token, once, and pins the E3 entry's connector", async () => {
    const { wallets, sheet, confirmCalls, isOccupied } = await ordered();
    const output = port();
    expect(
      await wallets.authorize(
        { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
        output,
      ),
    ).toMatchObject({ kind: "result", result: { status: "succeeded" } });
    expect(confirmCalls).toHaveLength(1);
    const [call] = confirmCalls;
    if (call?.method.kind !== "wallet") throw new Error("expected a wallet confirm");
    expect(call.method).toMatchObject({ connector: "paypal", row: { type: "paypal" } });
    expect(revealSensitive(call.method.payment)).toEqual({
      wallet: "paypal",
      data: { orderId: "ORDER_1" },
    });
    expect(output.replies).toEqual([{ isOk: true }]);
    expect(isOccupied()).toBe(false);
  });

  it("refuses a page's order id that is not the controller's, confirming nothing", async () => {
    const { wallets, sheet, confirmCalls, retrieveCalls } = await ordered();
    const before = retrieveCalls.length;
    const output = port();
    expect(
      await wallets.authorize(
        { ...authorization("OTHER_ORDER"), sheetId: sheet.id, owner: OWNER },
        output,
      ),
    ).toMatchObject({ kind: "refused", error: { code: "wallet_amount_mismatch" } });
    expect(confirmCalls).toEqual([]);
    expect(retrieveCalls).toHaveLength(before);
    expect(output.replies).toEqual([{ isOk: false }]);
  });

  it("refuses an approval with no order made, confirming nothing", async () => {
    const { wallets, confirmCalls } = await ready();
    const sheet = await issuedSheet(wallets);
    expect(
      await wallets.authorize(
        { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
        port(),
      ),
    ).toMatchObject({ kind: "refused", error: { code: "wallet_amount_mismatch" } });
    expect(confirmCalls).toEqual([]);
  });

  it("spends the order id: a replay of the same approval confirms nothing", async () => {
    const { wallets, sheet, confirmCalls } = await ordered();
    await wallets.authorize(
      { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
      port(),
    );
    expect(
      await wallets.authorize(
        { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
        port(),
      ),
    ).toMatchObject({ kind: "refused" });
    expect(confirmCalls).toHaveLength(1);
  });

  it("refuses an approval after the popup was cancelled", async () => {
    const { wallets, sheet, confirmCalls } = await ordered();
    wallets.closeSheet(sheet.id, OWNER, "cancelled");
    expect(
      await wallets.authorize(
        { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
        port(),
      ),
    ).toMatchObject({ kind: "refused", error: { code: "wallet_amount_mismatch" } });
    expect(confirmCalls).toEqual([]);
  });

  it("allows a new order after a payment that did not go through", async () => {
    const declined = paymentUpdate({ status: "requires_payment_method", declineMessage: "x" });
    const { wallets, sheet } = await ordered({
      confirmPayment: () => Promise.resolve(ok(declined)),
    });
    const output = port();
    await wallets.authorize(
      { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
      output,
    );
    expect(output.replies).toEqual([{ isOk: false }]);
    expect(orderOf(await wallets.createOrder(sheet.id, OWNER, link().signal))).toBe("ORDER_1");
  });

  it("holds the approval in manual mode, answers the page at once and confirms on the explicit resume", async () => {
    const { wallets, sheet, confirmCalls, isOccupied } = await ordered(
      {},
      {
        ...OPTIONS,
        confirmation: "manual",
      },
    );
    const output = port();
    const held: string[] = [];
    const running = wallets.authorize(
      { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
      { ...output, held: (id) => held.push(id) },
    );
    await flush();
    expect(output.replies).toEqual([{ isOk: true }]);
    expect(confirmCalls).toEqual([]);
    expect(isOccupied()).toBe(true);
    expect(await wallets.resume(held[0] ?? "", {})).toMatchObject({ status: "succeeded" });
    await running;
    expect(confirmCalls).toHaveLength(1);
    expect(isOccupied()).toBe(false);
  });

  it("answers a second approval of a held order as unavailable, keeping the first hold", async () => {
    const { wallets, sheet } = await ordered({}, { ...OPTIONS, confirmation: "manual" });
    const held: string[] = [];
    const running = wallets.authorize(
      { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
      { ...port(), held: (id) => held.push(id) },
    );
    await flush();
    expect(
      await wallets.authorize(
        { ...authorization("ORDER_1"), sheetId: sheet.id, owner: OWNER },
        port(),
      ),
    ).toMatchObject({ kind: "refused", error: { code: "wallet_unavailable" } });
    expect(await wallets.resume(held[0] ?? "", {})).toMatchObject({ status: "succeeded" });
    await running;
  });
});
