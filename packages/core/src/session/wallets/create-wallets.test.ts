// Tests for the engine's wallet side: when E3 starts, what the sheet is built from, and why a wallet is unavailable.
import { describe, expect, it } from "vitest";

import { ok } from "../../lib/result.js";
import { markSensitive } from "../../lib/sensitive.js";
import { spec } from "../../forms/test-helpers.js";
import type { GooglePayAuthorization } from "./google-authorization.js";
import { runConfirm } from "../confirm.js";
import { createWallets, type SheetOptions, type Wallets } from "./create-wallets.js";
import { HOLD_MS } from "./run-wallet-flow.js";
import { createSheetLock, MAX_SHEET_HOLD_MS } from "./sheet-lock.js";
import {
  createConfirmFixture,
  deferred,
  type FixtureOptions,
  flush,
  googleEntryBody,
  paymentUpdate,
  tokensOf,
  transportFailure,
} from "./wallets-harness.js";

const AUTHORIZATION: GooglePayAuthorization = {
  paymentMethodData: {
    type: "CARD",
    description: "Visa •••• 1111",
    info: { cardNetwork: "VISA", cardDetails: "1111" },
    tokenizationData: { type: "PAYMENT_GATEWAY", token: "tok" },
  },
};

const OPTIONS: SheetOptions = {
  labels: { total: "Total", subtotal: "Subtotal", shipping: "Shipping", tax: "Tax" },
};

async function ready(
  over: FixtureOptions & {
    walletEnvironment?: "production" | "test";
    publishableKey?: string;
    entry?: object;
  } = {},
) {
  const fixture = createConfirmFixture({
    ...over,
    loadSessionTokens:
      over.loadSessionTokens ??
      (() => Promise.resolve(ok(tokensOf({ ...googleEntryBody, ...over.entry })))),
  });
  const lock = createSheetLock(fixture.clock);
  const confirm = { ...fixture.confirm, isSheetOpen: lock.isOpen };
  const wallets = createWallets({
    confirm,
    lock,
    publishableKey: over.publishableKey ?? "pk_snd_123",
    walletEnvironment: over.walletEnvironment ?? "test",
  });
  wallets.prepare(["google_pay"]);
  await flush();
  return { ...fixture, confirm, wallets, lock };
}

const sheetOf = async (wallets: Wallets, wallet = "google_pay" as const) =>
  wallets.sheet(wallet, OPTIONS);

describe("createWallets", () => {
  it("is pending until a consumer asks and E3 and E5 answer, and makes no call before", async () => {
    let e3Calls = 0;
    const fixture = createConfirmFixture({
      loadSessionTokens: () => {
        e3Calls += 1;
        return Promise.resolve(ok(tokensOf(googleEntryBody)));
      },
    });
    const wallets = createWallets({
      confirm: fixture.confirm,
      lock: createSheetLock(fixture.clock),
      publishableKey: "pk_snd_123",
      walletEnvironment: "test",
    });
    expect(await sheetOf(wallets)).toEqual({ status: "pending" });
    expect(e3Calls).toBe(0);
    wallets.prepare(["google_pay"]);
    expect(await sheetOf(wallets)).toEqual({ status: "pending" });
    await flush();
    expect(e3Calls).toBe(1);
    expect(await sheetOf(wallets)).toMatchObject({ status: "ready" });
  });

  it("asks E3 only for the wallets the caller enabled, and for none when the list is empty", async () => {
    const requested: (readonly string[])[] = [];
    const fixture = createConfirmFixture({
      loadSessionTokens: (input) => {
        requested.push(input.wallets);
        return Promise.resolve(ok(tokensOf(googleEntryBody)));
      },
    });
    const wallets = createWallets({
      confirm: fixture.confirm,
      lock: createSheetLock(fixture.clock),
      publishableKey: "pk_snd_123",
      walletEnvironment: "test",
    });
    wallets.prepare([]);
    await flush();
    expect(requested).toEqual([]);
    wallets.prepare(["paypal"]);
    await flush();
    expect(requested).toEqual([["paypal"]]);
  });

  it("builds the sheet from the charge total and tells which contacts it collects", async () => {
    const { wallets } = await ready();
    const result = await sheetOf(wallets);
    expect(result).toMatchObject({
      status: "ready",
      sheet: {
        wallet: "google_pay",
        environment: "TEST",
        request: { transactionInfo: { totalPrice: "65.40", totalPriceLabel: "Total" } },
        contacts: { email: false, phone: false, billingAddress: false, shippingAddress: false },
      },
    });
  });

  it("shows the total with the shipping and tax the payment carries", async () => {
    const { wallets } = await ready({
      retrievePayment: () =>
        Promise.resolve(
          ok(paymentUpdate({ shippingCost: 500, orderTaxAmount: 120, netAmount: 7160 })),
        ),
    });
    const result = await sheetOf(wallets);
    if (result.status !== "ready") throw new Error("expected a sheet");
    expect(result.sheet.request.transactionInfo.totalPrice).toBe("71.60");
    expect(result.sheet.request.transactionInfo.displayItems).toHaveLength(3);
  });

  it.each([
    {
      name: "a surcharge applies",
      update: { surchargeAmount: 100, netAmount: 6640 },
      reason: "surcharge",
    },
    {
      name: "the parts do not add up",
      update: { shippingCost: 5, netAmount: 6540 },
      reason: "total_inconsistent",
    },
  ] as const)("is unavailable when $name", async ({ update, reason }) => {
    const { wallets, logs } = await ready({
      retrievePayment: () => Promise.resolve(ok(paymentUpdate(update))),
    });
    expect(await sheetOf(wallets)).toEqual({ status: "unavailable", reason });
    expect(logs).toContainEqual({
      name: "wallet.availability",
      attributes: { "openpurchase.wallet.type": "google_pay", available: false, reason },
    });
  });

  it("is unavailable for a three-decimal currency", async () => {
    const { wallets } = await ready({
      entry: {
        transaction_info: {
          country_code: "KW",
          currency_code: "KWD",
          total_price: "6.540",
          total_price_status: "Final",
        },
      },
      retrievePayment: () => Promise.resolve(ok(paymentUpdate({ currency: "KWD" }))),
    });
    expect(await sheetOf(wallets)).toEqual({
      status: "unavailable",
      reason: "currency_unsupported",
    });
  });

  it("is unavailable when E3 or E5 fails, or the wallet has no runtime", async () => {
    const failed = await ready({ retrievePayment: () => Promise.resolve(transportFailure()) });
    expect(await sheetOf(failed.wallets)).toEqual({
      status: "unavailable",
      reason: "request_failed",
    });
    const { wallets } = await ready();
    expect(await wallets.sheet("paypal", OPTIONS)).toEqual({
      status: "unavailable",
      reason: "unsupported_wallet",
    });
  });

  it("is unavailable with the backend's reason when E3 has no usable entry", async () => {
    const { wallets } = await ready({
      loadSessionTokens: () => Promise.resolve(ok(tokensOf())),
    });
    expect(await sheetOf(wallets)).toEqual({ status: "unavailable", reason: "no_entry" });
  });

  describe("environment", () => {
    it.each([
      { build: "production", key: "pk_prd_abc", expected: "PRODUCTION" },
      { build: "production", key: "pk_snd_abc", expected: "TEST" },
      { build: "test", key: "pk_prd_abc", expected: "TEST" },
    ] as const)("a $build build with $key runs $expected", async ({ build, key, expected }) => {
      const { wallets } = await ready({ walletEnvironment: build, publishableKey: key });
      expect(await sheetOf(wallets)).toMatchObject({ sheet: { environment: expected } });
    });

    it("is unavailable in PRODUCTION without a Google merchant id", async () => {
      const { wallets } = await ready({
        walletEnvironment: "production",
        publishableKey: "pk_prd_abc",
        entry: { merchant_info: { merchant_id: null, merchant_name: "Shop" } },
      });
      expect(await sheetOf(wallets)).toEqual({
        status: "unavailable",
        reason: "merchant_id_missing",
      });
    });
  });

  describe("required contacts", () => {
    it("asks the sheet for the fields the form needs, before the customer pays", async () => {
      const { wallets } = await ready({
        fieldSpecs: [spec("billing.address.line1"), spec("billing.phone.number"), spec("email")],
      });
      const result = await sheetOf(wallets);
      expect(result).toMatchObject({
        status: "ready",
        sheet: {
          contacts: { email: true, phone: true, billingAddress: true, shippingAddress: false },
          request: { emailRequired: true },
        },
      });
    });

    it("is unavailable when a required field is one the sheet cannot fill", async () => {
      const { wallets } = await ready({
        fieldSpecs: [spec("billing.address.line1"), spec("billing.phone.country_code")],
      });
      expect(await sheetOf(wallets)).toEqual({
        status: "unavailable",
        reason: "contact_not_collectable",
      });
    });
  });

  it("answers pending for an answer that was overtaken while the form compiled", async () => {
    const gate = deferred<boolean>();
    const { wallets } = await ready({
      forms: (real) => ({
        compile: async (...args) => {
          await gate.promise;
          return real.compile(...args);
        },
        dispose: () => undefined,
      }),
    });
    const running = sheetOf(wallets);
    await flush();
    wallets.restart();
    gate.resolve(true);
    expect(await running).toEqual({ status: "pending" });
  });

  it("issues a sheet per call and authorizes each one: every wallet host has its own", async () => {
    const { wallets } = await ready();
    const first = await sheetOf(wallets);
    const second = await sheetOf(wallets);
    if (first.status !== "ready" || second.status !== "ready") throw new Error("expected sheets");
    expect(first.sheet.id).not.toBe(second.sheet.id);
    const port = {
      reply: () => undefined,
      signal: new AbortController().signal,
      flow: () => undefined,
      held: () => undefined,
    };
    const authorization = markSensitive(AUTHORIZATION);
    expect(
      await wallets.authorize(
        { wallet: "google_pay", sheetId: "unknown-sheet", authorization },
        port,
      ),
    ).toMatchObject({ kind: "refused", error: { code: "wallet_amount_mismatch" } });
    expect(
      await wallets.authorize(
        { wallet: "google_pay", sheetId: first.sheet.id, authorization },
        port,
      ),
    ).toMatchObject({ kind: "result", result: { status: "succeeded" } });
  });

  it("refuses a sheet issued before the payment data was refreshed", async () => {
    const { wallets } = await ready();
    const old = await sheetOf(wallets);
    if (old.status !== "ready") throw new Error("expected a sheet");
    wallets.restart();
    expect(
      await wallets.authorize(
        {
          wallet: "google_pay",
          sheetId: old.sheet.id,
          authorization: markSensitive(AUTHORIZATION),
        },
        {
          reply: () => undefined,
          signal: new AbortController().signal,
          flow: () => undefined,
          held: () => undefined,
        },
      ),
    ).toMatchObject({ kind: "refused", error: { code: "wallet_amount_mismatch" } });
  });

  it("keeps a merchant confirm refused while a declined sheet stays open, until its cancel or the hold cap", async () => {
    const declined = paymentUpdate({ status: "requires_payment_method", declineMessage: "x" });
    const { wallets, lock, clock } = await ready({
      confirmCard: () => Promise.resolve(ok(declined)),
    });
    const issued = await sheetOf(wallets);
    if (issued.status !== "ready") throw new Error("expected a sheet");
    const port = {
      reply: () => undefined,
      signal: new AbortController().signal,
      flow: () => undefined,
      held: () => undefined,
    };
    const input = {
      wallet: "google_pay" as const,
      sheetId: issued.sheet.id,
      authorization: markSensitive(AUTHORIZATION),
    };
    wallets.openSheet("google_pay");
    await wallets.authorize(input, port);
    expect(lock.isOpen()).toBe(true);
    // The retry in the same sheet is not blocked by the hold it belongs to.
    expect(await wallets.authorize(input, port)).toMatchObject({ kind: "result" });
    expect(lock.isOpen()).toBe(true);
    wallets.closeSheet("google_pay", "cancelled");
    expect(lock.isOpen()).toBe(false);
    wallets.openSheet("google_pay");
    await wallets.authorize(input, port);
    clock.advance(MAX_SHEET_HOLD_MS);
    expect(lock.isOpen()).toBe(false);
  });

  it("logs counts and enums only: never a connector name", async () => {
    const { wallets, logs } = await ready();
    await sheetOf(wallets);
    expect(logs.map((log) => log.name)).toEqual([
      "wallet.session_tokens.requested",
      "wallet.entry.selected",
      "wallet.availability",
    ]);
    expect(JSON.stringify(logs)).not.toContain("stripe");
  });

  it("holds the sheet lock between the click and the close, and logs a cancel", async () => {
    const { wallets, lock, logs } = await ready();
    wallets.openSheet("google_pay");
    expect(lock.isOpen()).toBe(true);
    wallets.closeSheet("google_pay", "cancelled");
    expect(lock.isOpen()).toBe(false);
    wallets.openSheet("google_pay");
    wallets.closeSheet("google_pay", "failed");
    expect(logs.map((log) => log.name).filter((name) => name.startsWith("wallet.sheet"))).toEqual([
      "wallet.sheet.opened",
      "wallet.sheet.cancelled",
      "wallet.sheet.opened",
    ]);
  });

  it("starts nothing for a session that has ended", () => {
    let e3Calls = 0;
    const fixture = createConfirmFixture({
      state: "expired",
      loadSessionTokens: () => {
        e3Calls += 1;
        return Promise.resolve(ok(tokensOf()));
      },
    });
    const wallets = createWallets({
      confirm: fixture.confirm,
      lock: createSheetLock(fixture.clock),
      publishableKey: "pk_snd_123",
      walletEnvironment: "test",
    });
    wallets.prepare(["google_pay"]);
    expect(e3Calls).toBe(0);
  });

  describe("manual confirmation", () => {
    const manualOptions: SheetOptions = { ...OPTIONS, confirmation: "manual" };

    async function held() {
      const harness = await ready();
      const issued = await harness.wallets.sheet("google_pay", manualOptions);
      if (issued.status !== "ready") throw new Error("expected a sheet");
      harness.wallets.openSheet("google_pay");
      const authorized: string[] = [];
      let holdId = "";
      const running = harness.wallets.authorize(
        {
          wallet: "google_pay",
          sheetId: issued.sheet.id,
          authorization: markSensitive(AUTHORIZATION),
        },
        {
          reply: () => undefined,
          signal: new AbortController().signal,
          flow: () => undefined,
          held: (id) => {
            authorized.push("held");
            holdId = id;
          },
        },
      );
      await flush();
      return { ...harness, issued: issued.sheet, running, authorized, holdId: () => holdId };
    }

    it("builds a sheet with no callback intent, and the auto sheet keeps its intent", async () => {
      const { wallets } = await ready();
      const manual = await wallets.sheet("google_pay", manualOptions);
      const auto = await wallets.sheet("google_pay", OPTIONS);
      expect(manual).toMatchObject({
        status: "ready",
        sheet: { request: { callbackIntents: [] } },
      });
      expect(auto).toMatchObject({
        status: "ready",
        sheet: { request: { callbackIntents: ["PAYMENT_AUTHORIZATION"] } },
      });
    });

    it("refuses a plain confirm while held, and resumes only on the explicit call", async () => {
      const { wallets, confirm, running, authorized, confirmCalls, lock, holdId } = await held();
      expect(authorized).toEqual(["held"]);
      expect(lock.isOpen()).toBe(true);
      await expect(runConfirm(confirm)).rejects.toMatchObject({ code: "flow_in_progress" });
      expect(confirmCalls).toHaveLength(0);
      expect(await wallets.resume("hold_other", {})).toMatchObject({
        status: "requires_payment_method",
      });
      expect(lock.isOpen()).toBe(true);
      const resumed = wallets.resume(holdId(), {});
      expect(await resumed).toMatchObject({ status: "succeeded" });
      expect(await running).toMatchObject({ kind: "result", isResumed: true });
      expect(confirmCalls).toHaveLength(1);
      expect(lock.isOpen()).toBe(false);
    });

    it("returns a retryable value, not a throw, for a resume without a hold", async () => {
      const { wallets } = await ready();
      expect(await wallets.resume("hold_1", {})).toMatchObject({
        status: "requires_payment_method",
        error: { code: "wallet_cancelled", isRetryable: true },
      });
    });

    it("does not let a refused second click's cancel release the held lock", async () => {
      const { wallets, lock, running, holdId } = await held();
      wallets.closeSheet("google_pay", "cancelled");
      expect(lock.isOpen()).toBe(true);
      await wallets.resume(holdId(), {});
      await running;
    });

    it("ends the hold at expiry, nothing charged, and a later resume gets the value", async () => {
      const { wallets, clock, running, confirmCalls, lock, holdId } = await held();
      clock.advance(HOLD_MS);
      expect(await running).toEqual({ kind: "expired" });
      expect(lock.isOpen()).toBe(false);
      expect(await wallets.resume(holdId(), {})).toMatchObject({
        status: "requires_payment_method",
        error: { isRetryable: true },
      });
      expect(confirmCalls).toHaveLength(0);
    });

    it("ends the hold when the session's wallets are disposed", async () => {
      const { wallets, running, confirmCalls, lock, holdId } = await held();
      wallets.dispose();
      expect(await running).toMatchObject({ kind: "refused" });
      expect(lock.isOpen()).toBe(false);
      expect(await wallets.resume(holdId(), {})).toMatchObject({
        status: "requires_payment_method",
      });
      expect(confirmCalls).toHaveLength(0);
    });

    it("keeps the hold below the sheet lock's cap", () => {
      expect(HOLD_MS).toBeLessThan(MAX_SHEET_HOLD_MS);
    });
  });
});
