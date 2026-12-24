// Tests for the engine's wallet side: when E3 starts, what the sheet is built from, and why a wallet is unavailable.
import { describe, expect, it } from "vitest";

import { ok } from "../../../lib/result.js";
import { markSensitive } from "../../../lib/brand.js";
import { spec } from "../../../forms/forms.fixtures.js";
import type { GooglePayAuthorization } from "../google-pay/google-authorization.js";
import { runConfirm } from "../../confirm/confirm.js";
import { createWallets, type Wallets } from "./create-wallets.js";
import type { ApplePayAuthorization } from "../apple-pay/apple-authorization.js";
import type { SheetOptions } from "./wallet-sheet.js";
import { sheetTimers } from "../sheet/sheet-machine.js";
import type { FormsEngine } from "../../form-bridge/forms-engine.js";
import {
  createConfirmFixture,
  deferred,
  type FixtureOptions,
  flush,
  transportFailure,
} from "./wallets.fixtures.js";
import {
  appleEntryBody,
  googleEntryBody,
  paymentUpdate,
  paypalEntryBody,
  tokensOf,
} from "../sheet/wallet-entries.fixtures.js";

// The flow's limits: the merchant session, a held sheet and Apple's one budget.
const MERCHANT_SESSION_TIMEOUT_MS = 15_000;
const HOLD_MS = 60_000;
const SHEET_BUDGET_MS = 25_000;
// The sheet lock's cap, as an open sheet arms it.
const MAX_SHEET_HOLD_MS =
  sheetTimers({ type: "open", orders: 0, clicks: 1, orderId: undefined })[0]?.after ?? 0;

const AUTHORIZATION: GooglePayAuthorization = {
  paymentMethodData: {
    type: "CARD",
    description: "Visa •••• 1111",
    info: { cardNetwork: "VISA", cardDetails: "1111" },
    tokenizationData: { type: "PAYMENT_GATEWAY", token: "tok" },
  },
};

const OWNER = "link-1";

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
  const { confirm } = fixture;
  const wallets = createWallets({
    confirm,
    sheets: fixture.sheets,
    publishableKey: over.publishableKey ?? "pk_snd_123",
    walletEnvironment: over.walletEnvironment ?? "test",
  });
  wallets.prepare(["google_pay"]);
  await flush();
  return { ...fixture, confirm, wallets, isOccupied: () => fixture.sheets.isOccupied() };
}

const sheetOf = async (wallets: Wallets, wallet = "google_pay" as const) =>
  wallets.sheet(wallet, OPTIONS, OWNER);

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
      sheets: fixture.sheets,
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
      sheets: fixture.sheets,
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

  it("gives a wallet added later its own E3 call: pending until it answers, and its failure leaves the others", async () => {
    const added = deferred<Awaited<ReturnType<NonNullable<FixtureOptions["loadSessionTokens"]>>>>();
    const requested: (readonly string[])[] = [];
    const { wallets } = await ready({
      loadSessionTokens: (input) => {
        requested.push(input.wallets);
        return input.wallets.includes("paypal")
          ? added.promise
          : Promise.resolve(ok(tokensOf(googleEntryBody)));
      },
    });
    wallets.prepare(["google_pay", "paypal"]);
    expect(requested).toEqual([["google_pay"], ["paypal"]]);
    expect(await wallets.sheet("paypal", OPTIONS, OWNER)).toEqual({ status: "pending" });
    expect(await sheetOf(wallets)).toMatchObject({ status: "ready" });
    added.resolve(transportFailure());
    await flush();
    expect(await wallets.sheet("paypal", OPTIONS, OWNER)).toEqual({
      status: "unavailable",
      reason: "request_failed",
    });
    expect(await sheetOf(wallets)).toMatchObject({ status: "ready" });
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
    if (result.status !== "ready" || result.sheet.wallet !== "google_pay") {
      throw new Error("expected a Google Pay sheet");
    }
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

  it("is unavailable when E3 or E5 fails", async () => {
    const failed = await ready({ retrievePayment: () => Promise.resolve(transportFailure()) });
    expect(await sheetOf(failed.wallets)).toEqual({
      status: "unavailable",
      reason: "request_failed",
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
        { wallet: "google_pay", sheetId: "unknown-sheet", owner: OWNER, authorization },
        port,
      ),
    ).toMatchObject({ kind: "refused", error: { code: "wallet_amount_mismatch" } });
    expect(
      await wallets.authorize(
        { wallet: "google_pay", sheetId: first.sheet.id, owner: OWNER, authorization },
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
          owner: OWNER,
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
    const { wallets, isOccupied, clock } = await ready({
      confirmPayment: () => Promise.resolve(ok(declined)),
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
      owner: OWNER,
      authorization: markSensitive(AUTHORIZATION),
    };
    wallets.openSheet(issued.sheet.id, OWNER);
    await wallets.authorize(input, port);
    expect(isOccupied()).toBe(true);
    // The retry in the same sheet is not blocked by the hold it belongs to.
    expect(await wallets.authorize(input, port)).toMatchObject({ kind: "result" });
    expect(isOccupied()).toBe(true);
    wallets.closeSheet(issued.sheet.id, OWNER, "cancelled");
    expect(isOccupied()).toBe(false);
    wallets.openSheet(issued.sheet.id, OWNER);
    await wallets.authorize(input, port);
    clock.advance(MAX_SHEET_HOLD_MS);
    expect(isOccupied()).toBe(false);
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
    const { wallets, isOccupied, logs } = await ready();
    const issued = await sheetOf(wallets);
    if (issued.status !== "ready") throw new Error("expected a sheet");
    const { id } = issued.sheet;
    wallets.openSheet(id, OWNER);
    expect(isOccupied()).toBe(true);
    wallets.closeSheet(id, OWNER, "cancelled");
    expect(isOccupied()).toBe(false);
    wallets.openSheet(id, OWNER);
    wallets.closeSheet(id, OWNER, "failed");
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
      sheets: fixture.sheets,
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
      const issued = await harness.wallets.sheet("google_pay", manualOptions, OWNER);
      if (issued.status !== "ready") throw new Error("expected a sheet");
      harness.wallets.openSheet(issued.sheet.id, OWNER);
      const authorized: string[] = [];
      let holdId = "";
      const running = harness.wallets.authorize(
        {
          wallet: "google_pay",
          sheetId: issued.sheet.id,
          owner: OWNER,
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
      const manual = await wallets.sheet("google_pay", manualOptions, OWNER);
      const auto = await wallets.sheet("google_pay", OPTIONS, OWNER);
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
      const { wallets, confirm, running, authorized, confirmCalls, isOccupied, holdId } =
        await held();
      expect(authorized).toEqual(["held"]);
      expect(isOccupied()).toBe(true);
      await expect(runConfirm(confirm)).rejects.toMatchObject({ code: "flow_in_progress" });
      expect(confirmCalls).toHaveLength(0);
      expect(await wallets.resume("hold_other", {})).toMatchObject({
        status: "requires_payment_method",
      });
      expect(isOccupied()).toBe(true);
      const resumed = wallets.resume(holdId(), {});
      expect(await resumed).toMatchObject({ status: "succeeded" });
      expect(await running).toMatchObject({ kind: "result", isResumed: true });
      expect(confirmCalls).toHaveLength(1);
      expect(isOccupied()).toBe(false);
    });

    it("returns a retryable value, not a throw, for a resume without a hold", async () => {
      const { wallets } = await ready();
      expect(await wallets.resume("hold_1", {})).toMatchObject({
        status: "requires_payment_method",
        error: { code: "wallet_cancelled", isRetryable: true },
      });
    });

    it("does not let a refused second click's cancel release the held lock", async () => {
      const { wallets, isOccupied, running, holdId, issued } = await held();
      wallets.closeSheet(issued.id, OWNER, "cancelled");
      expect(isOccupied()).toBe(true);
      await wallets.resume(holdId(), {});
      await running;
    });

    it("ends the hold at expiry, nothing charged, and a later resume gets the value", async () => {
      const { wallets, clock, running, confirmCalls, isOccupied, holdId } = await held();
      clock.advance(HOLD_MS);
      expect(await running).toEqual({ kind: "expired" });
      expect(isOccupied()).toBe(false);
      expect(await wallets.resume(holdId(), {})).toMatchObject({
        status: "requires_payment_method",
        error: { isRetryable: true },
      });
      expect(confirmCalls).toHaveLength(0);
    });

    it("ends the hold when the session's wallets are disposed", async () => {
      const { wallets, running, confirmCalls, isOccupied, holdId } = await held();
      wallets.dispose();
      expect(await running).toMatchObject({ kind: "refused" });
      expect(isOccupied()).toBe(false);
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

describe("createWallets single flight", () => {
  async function twoSheets() {
    const harness = await ready();
    const first = await harness.wallets.sheet("google_pay", OPTIONS, "link-1");
    const second = await harness.wallets.sheet("google_pay", OPTIONS, "link-2");
    if (first.status !== "ready" || second.status !== "ready") throw new Error("expected sheets");
    return { ...harness, first: first.sheet.id, second: second.sheet.id };
  }
  it("takes one sheet at a time: the second click changes nothing until the first closes", async () => {
    const { wallets, first, second, sheets, isOccupied } = await twoSheets();
    wallets.openSheet(first, "link-1");
    wallets.openSheet(second, "link-2");
    expect(sheets.find(second, "link-2")?.state.type).toBe("idle");
    wallets.closeSheet(second, "link-2", "cancelled");
    expect(isOccupied()).toBe(true);
    wallets.closeSheet(first, "link-1", "cancelled");
    expect(isOccupied()).toBe(false);
    wallets.openSheet(second, "link-2");
    expect(isOccupied()).toBe(true);
  });

  it("keeps the cap of a sheet that is clicked again", async () => {
    const { wallets, first, clock, isOccupied } = await twoSheets();
    wallets.openSheet(first, "link-1");
    clock.advance(MAX_SHEET_HOLD_MS - 1);
    wallets.openSheet(first, "link-1");
    clock.advance(1);
    expect(isOccupied()).toBe(false);
  });

  it("ignores a cancel or a click for a sheet of another link, and closes by the id it names", async () => {
    const { wallets, first, second, isOccupied, sheets } = await twoSheets();
    wallets.openSheet(first, "link-1");
    wallets.closeSheet(first, "link-2", "cancelled");
    expect(isOccupied()).toBe(true);
    wallets.openSheet(second, "link-1");
    expect(sheets.find(second, "link-2")?.state.type).toBe("idle");
    wallets.closeSheet(first, "link-1", "cancelled");
    expect(isOccupied()).toBe(false);
  });

  it("releases a link's sheets without touching another link's open sheet", async () => {
    const { wallets, first, second, sheets } = await twoSheets();
    wallets.openSheet(second, "link-2");
    wallets.release("link-1");
    expect(sheets.find(first, "link-1")).toBeUndefined();
    expect(sheets.find(second, "link-2")?.state.type).toBe("open");
  });

  it("builds no sheet for a link that was released", async () => {
    const { wallets, sheets } = await twoSheets();
    wallets.release("link-1");
    expect(await wallets.sheet("google_pay", OPTIONS, "link-1")).toEqual({ status: "pending" });
    expect(sheets.isOccupied()).toBe(false);
  });

  it("refuses a click while the session cannot start a flow, and tells the buttons so", async () => {
    const { wallets, first, setPhase, sheets } = await twoSheets();
    expect(wallets.busy.getState()).toBe(false);
    setPhase("busy");
    wallets.openSheet(first, "link-1");
    expect(sheets.find(first, "link-1")?.state.type).toBe("idle");
    expect(wallets.startRefusal("confirm")).toBe("busy");
    expect(wallets.startRefusal("click")).toBe("busy");
  });

  it("tells the buttons about a sheet in the way, and when it is gone", async () => {
    const { wallets, first } = await twoSheets();
    const busy: boolean[] = [];
    wallets.busy.subscribe((isBusy) => {
      busy.push(isBusy);
    });
    wallets.openSheet(first, "link-1");
    wallets.closeSheet(first, "link-1", "cancelled");
    expect(busy).toEqual([true, false]);
    expect(wallets.startRefusal("confirm")).toBeUndefined();
  });
});

describe("createWallets with Apple Pay", () => {
  const appleAuthorization: ApplePayAuthorization = {
    paymentData: '{"version":"EC_v1"}',
    paymentMethod: { displayName: "Visa 1111", network: "Visa", type: "debit" },
    transactionIdentifier: "txn_1",
  };
  const freshSession = { epochTimestamp: 2, merchantSessionIdentifier: "fresh", nonce: "n2" };

  // The two calls that start the slot, one per wallet; any call after them is a refetch.
  const startCalls = 2;
  const startAnswer = (wallets: readonly string[]) =>
    Promise.resolve(ok(tokensOf(wallets[0] === "google_pay" ? googleEntryBody : appleEntryBody)));

  async function appleReady(over: FixtureOptions = {}) {
    const calls: (readonly string[])[] = [];
    const fixture = createConfirmFixture({
      ...over,
      loadSessionTokens:
        over.loadSessionTokens ??
        ((input) => {
          calls.push(input.wallets);
          return calls.length <= startCalls
            ? startAnswer(input.wallets)
            : Promise.resolve(
                ok(tokensOf({ ...appleEntryBody, session_token_data: freshSession })),
              );
        }),
    });
    const { confirm } = fixture;
    const wallets = createWallets({
      confirm,
      sheets: fixture.sheets,
      publishableKey: "pk_snd_123",
      walletEnvironment: "test",
    });
    wallets.prepare(["apple_pay", "google_pay"]);
    await flush();
    return { ...fixture, wallets, calls };
  }

  const appleSheet = async (wallets: Wallets, options: SheetOptions = OPTIONS) => {
    const result = await wallets.sheet("apple_pay", options, OWNER);
    if (result.status !== "ready" || result.sheet.wallet !== "apple_pay") {
      throw new Error("expected an Apple Pay sheet");
    }
    return result.sheet;
  };

  it("builds the sheet from the charge total, with the shipping and tax the payment carries", async () => {
    const { wallets } = await appleReady({
      retrievePayment: () =>
        Promise.resolve(
          ok(paymentUpdate({ shippingCost: 500, orderTaxAmount: 120, netAmount: 7160 })),
        ),
    });
    const sheet = await appleSheet(wallets);
    expect(sheet.request).toMatchObject({
      countryCode: "US",
      currencyCode: "USD",
      total: { label: "applepay", type: "final", amount: "71.60" },
      lineItems: [
        { label: "Subtotal", amount: "65.40" },
        { label: "Shipping", amount: "5.00" },
        { label: "Tax", amount: "1.20" },
      ],
    });
    expect(sheet.contacts).toEqual({
      email: false,
      phone: false,
      billingAddress: false,
      shippingAddress: false,
    });
  });

  it("asks for what the merchant collects, and never for a phone from `collect`", async () => {
    const { wallets } = await appleReady();
    const sheet = await appleSheet(wallets, {
      ...OPTIONS,
      collect: { email: true, billingAddress: true, shippingAddress: true },
    });
    expect(sheet.request).toMatchObject({
      requiredBillingContactFields: ["postalAddress", "name"],
      requiredShippingContactFields: ["postalAddress", "name", "email"],
    });
    expect(sheet.contacts.phone).toBe(false);
  });

  it("asks for the contacts the backend's flags name, a phone included", async () => {
    const { wallets } = await appleReady({
      loadSessionTokens: () =>
        Promise.resolve(
          ok(
            tokensOf({
              ...appleEntryBody,
              payment_request_data: {
                ...appleEntryBody?.payment_request_data,
                required_billing_contact_fields: ["postalAddress"],
                required_shipping_contact_fields: ["postalAddress", "phone", "email"],
              },
            }),
          ),
        ),
    });
    const sheet = await appleSheet(wallets);
    expect(sheet.request).toMatchObject({
      requiredBillingContactFields: ["postalAddress", "name"],
      requiredShippingContactFields: ["postalAddress", "name", "email", "phone"],
    });
    expect(sheet.contacts).toEqual({
      email: true,
      phone: true,
      billingAddress: true,
      shippingAddress: true,
    });
  });

  it("is unavailable for a recurring request, and an Apple failure leaves Google ready", async () => {
    const { wallets } = await appleReady({
      loadSessionTokens: () =>
        Promise.resolve(
          ok(
            tokensOf(
              {
                ...appleEntryBody,
                payment_request_data: {
                  ...appleEntryBody?.payment_request_data,
                  recurring_payment_request: { payment_description: "Monthly" },
                },
              },
              googleEntryBody,
            ),
          ),
        ),
    });
    expect(await wallets.sheet("apple_pay", OPTIONS, OWNER)).toEqual({
      status: "unavailable",
      reason: "recurring_unsupported",
    });
    expect(await wallets.sheet("google_pay", OPTIONS, OWNER)).toMatchObject({ status: "ready" });
  });

  describe("merchantSession", () => {
    it("asks E3 once for Apple only and returns the fresh session of the issued connector", async () => {
      const { wallets, calls } = await appleReady();
      const sheet = await appleSheet(wallets);
      const signal = new AbortController().signal;
      expect(await wallets.merchantSession(sheet.id, OWNER, signal)).toEqual({
        kind: "session",
        merchantSession: freshSession,
      });
      expect(calls).toEqual([["apple_pay"], ["google_pay"], ["apple_pay"]]);
      // The sheet and its slot are untouched: the same sheet still authorizes.
      expect(await wallets.sheet("apple_pay", OPTIONS, OWNER)).toMatchObject({ status: "ready" });
    });

    it("refuses an unknown sheet and a wallet that has no merchant validation, calling nothing", async () => {
      const { wallets, calls } = await appleReady();
      const google = await wallets.sheet("google_pay", OPTIONS, OWNER);
      if (google.status !== "ready") throw new Error("expected a sheet");
      const signal = new AbortController().signal;
      expect(await wallets.merchantSession("nope", OWNER, signal)).toMatchObject({
        kind: "refused",
        error: { code: "wallet_amount_mismatch" },
      });
      expect(await wallets.merchantSession(google.sheet.id, OWNER, signal)).toMatchObject({
        kind: "refused",
        error: { code: "wallet_unavailable" },
      });
      expect(calls).toHaveLength(startCalls);
    });

    it("refuses a sheet from before the payment data was refreshed", async () => {
      const { wallets } = await appleReady();
      const sheet = await appleSheet(wallets);
      wallets.restart();
      expect(
        await wallets.merchantSession(sheet.id, OWNER, new AbortController().signal),
      ).toMatchObject({
        kind: "refused",
        error: { code: "wallet_amount_mismatch" },
      });
    });

    it.each([
      ["a failed call", () => Promise.resolve(transportFailure())],
      ["a thrown call", () => Promise.reject(new TypeError("boom"))],
      [
        "an answer with no session",
        () => Promise.resolve(ok(tokensOf({ wallet_name: "no_session_token_received" }))),
      ],
    ])(
      "is a setup error for %s, with no retry, and the sheet cannot be paid",
      async (...[, fail]) => {
        let count = 0;
        const { wallets, confirmCalls, logs } = await appleReady({
          loadSessionTokens: (input) => {
            count += 1;
            return count <= startCalls ? startAnswer(input.wallets) : fail();
          },
        });
        const sheet = await appleSheet(wallets);
        // The validation of an open sheet: Apple asks for it while its sheet is on screen.
        wallets.openSheet(sheet.id, OWNER);
        expect(
          await wallets.merchantSession(sheet.id, OWNER, new AbortController().signal),
        ).toMatchObject({
          kind: "refused",
          error: { code: "wallet_setup_failed", type: "wallet_error" },
        });
        expect(count).toBe(startCalls + 1);
        expect(logs).toContainEqual({
          name: "wallet.merchant_session",
          attributes: { "openpurchase.wallet.type": "apple_pay", outcome: "failed" },
        });
        // The page authorized anyway: the customer is told the setup is wrong and nothing is charged.
        const replies: unknown[] = [];
        const outcome = await wallets.authorize(
          {
            wallet: "apple_pay",
            sheetId: sheet.id,
            owner: OWNER,
            authorization: markSensitive(appleAuthorization),
          },
          {
            reply: (completion) => replies.push(completion),
            signal: new AbortController().signal,
            flow: () => undefined,
            held: () => undefined,
          },
        );
        expect(outcome).toMatchObject({ kind: "refused", error: { code: "wallet_setup_failed" } });
        expect(replies).toEqual([
          { status: "failure", errors: [{ code: "unknown", message: "msg:wallet_setup_failed" }] },
        ]);
        expect(confirmCalls).toHaveLength(0);
      },
    );

    it("binds a late failed answer to its own click: a later click is not failed by it", async () => {
      let count = 0;
      let answer: (value: ReturnType<typeof transportFailure>) => void = () => undefined;
      const { wallets } = await appleReady({
        loadSessionTokens: (input) => {
          count += 1;
          return count <= startCalls
            ? startAnswer(input.wallets)
            : new Promise((resolve) => {
                answer = resolve;
              });
        },
      });
      const sheet = await appleSheet(wallets);
      wallets.openSheet(sheet.id, OWNER);
      const late = wallets.merchantSession(sheet.id, OWNER, new AbortController().signal);
      // The customer closes the sheet and clicks again before the first answer arrives.
      wallets.closeSheet(sheet.id, OWNER, "cancelled");
      wallets.openSheet(sheet.id, OWNER);
      answer(transportFailure());
      expect(await late).toMatchObject({ kind: "refused", error: { code: "wallet_setup_failed" } });
      const outcome = await wallets.authorize(
        {
          wallet: "apple_pay",
          sheetId: sheet.id,
          owner: OWNER,
          authorization: markSensitive(appleAuthorization),
        },
        {
          reply: () => undefined,
          signal: new AbortController().signal,
          flow: () => undefined,
          held: () => undefined,
        },
      );
      expect(outcome).toMatchObject({ kind: "result" });
    });

    it("has one deadline for the call, on the clock", async () => {
      let count = 0;
      const { wallets, clock } = await appleReady({
        loadSessionTokens: (...[input, options]) => {
          count += 1;
          if (count <= startCalls) return startAnswer(input.wallets);
          return new Promise((resolve) => {
            options?.signal?.addEventListener("abort", () => {
              resolve(transportFailure());
            });
          });
        },
      });
      const sheet = await appleSheet(wallets);
      const running = wallets.merchantSession(sheet.id, OWNER, new AbortController().signal);
      await flush();
      clock.advance(MERCHANT_SESSION_TIMEOUT_MS);
      expect(await running).toMatchObject({
        kind: "refused",
        error: { code: "wallet_setup_failed" },
      });
    });

    it("stops when the page's link closes", async () => {
      let count = 0;
      const { wallets } = await appleReady({
        loadSessionTokens: (...[input, options]) => {
          count += 1;
          if (count <= startCalls) return startAnswer(input.wallets);
          return new Promise((resolve) => {
            options?.signal?.addEventListener("abort", () => {
              resolve(transportFailure());
            });
          });
        },
      });
      const sheet = await appleSheet(wallets);
      const link = new AbortController();
      const running = wallets.merchantSession(sheet.id, OWNER, link.signal);
      await flush();
      link.abort();
      expect(await running).toMatchObject({ kind: "refused" });
    });

    it("asks nothing for a session that has ended", async () => {
      const { wallets, calls } = await appleReady({ state: "destroyed" });
      expect(
        await wallets.merchantSession("any", OWNER, new AbortController().signal),
      ).toMatchObject({
        kind: "refused",
        error: { code: "wallet_unavailable" },
      });
      expect(calls).toEqual([]);
    });
  });

  it("keeps the budget below the sheet lock's cap", () => {
    expect(SHEET_BUDGET_MS).toBeLessThan(MAX_SHEET_HOLD_MS);
  });
});

describe("what one sheet is built from", () => {
  it.each([
    { title: "a delayed token", entry: { delayed_session_token: true }, reason: "delayed_session" },
    {
      title: "an eligibility check",
      entry: { sdk_next_action: { next_action: "eligibility_check" } },
      reason: "eligibility_check",
    },
  ])("passes on why the backend's entry cannot run: $title", async ({ entry, reason }) => {
    const { wallets, logs } = await ready({ entry });
    expect(await sheetOf(wallets)).toEqual({ status: "unavailable", reason });
    expect(logs.map((log) => log.name)).not.toContain("wallet.entry.selected");
  });

  it("logs how many entries it could have chosen from", async () => {
    const { wallets, logs } = await ready({
      loadSessionTokens: () =>
        Promise.resolve(ok(tokensOf(googleEntryBody, { ...googleEntryBody, connector: "adyen" }))),
    });
    await sheetOf(wallets);
    expect(logs.find((log) => log.name === "wallet.entry.selected")?.attributes).toEqual({
      "openpurchase.wallet.type": "google_pay",
      candidates: 2,
    });
    expect(logs.find((log) => log.name === "wallet.availability")?.attributes).toEqual({
      "openpurchase.wallet.type": "google_pay",
      available: true,
    });
  });

  it("reads the quoted price against the list's amount and shows what the payment now charges", async () => {
    const { wallets } = await ready({
      retrievePayment: () => Promise.resolve(ok(paymentUpdate({ amount: 7000, netAmount: 7000 }))),
    });
    expect(await sheetOf(wallets)).toMatchObject({
      sheet: { request: { transactionInfo: { totalPrice: "70.00" } } },
    });
  });

  it("opens PayPal in the currency the payment is in now", async () => {
    const { confirm, sheets } = createConfirmFixture({
      loadSessionTokens: () =>
        Promise.resolve(ok(tokensOf({ ...paypalEntryBody, currency: null }))),
      retrievePayment: () => Promise.resolve(ok(paymentUpdate({ currency: "EUR" }))),
    });
    const wallets = createWallets({
      confirm,
      sheets,
      publishableKey: "pk_snd_123",
      walletEnvironment: "test",
    });
    wallets.prepare(["paypal"]);
    await flush();
    expect(await wallets.sheet("paypal", OPTIONS, OWNER)).toMatchObject({
      status: "ready",
      sheet: { wallet: "paypal", currency: "EUR" },
    });
  });

  it.each([
    { kind: "payment", mandateType: "non_mandate" },
    { kind: "setup", mandateType: "mandate" },
  ] as const)(
    "compiles the form of the wallet's own method for a $kind",
    async ({ kind, mandateType }) => {
      const compiled: Parameters<FormsEngine["compile"]>[0][] = [];
      const fixture = createConfirmFixture({
        forms: (real) => ({
          compile: (request, options) => {
            compiled.push(request);
            return real.compile(request, options);
          },
          dispose: () => undefined,
        }),
      });
      const list = { ...fixture.list, payment: { ...fixture.list.payment, kind } };
      const wallets = createWallets({
        confirm: { ...fixture.confirm, getList: () => list },
        sheets: fixture.sheets,
        publishableKey: "pk_snd_123",
        walletEnvironment: "test",
      });
      wallets.prepare(["google_pay"]);
      await flush();
      await sheetOf(wallets);
      expect(compiled).toEqual([
        { paymentMethod: "google_pay", category: "wallet", kind: "wallet", mandateType },
      ]);
    },
  );

  it("builds a sheet without compiling a form when there is no list", async () => {
    const { confirm, sheets } = createConfirmFixture({
      forms: () => ({
        compile: () => Promise.reject(new Error("must not compile")),
        dispose: () => undefined,
      }),
    });
    const wallets = createWallets({
      confirm: { ...confirm, getList: () => undefined },
      sheets,
      publishableKey: "pk_snd_123",
      walletEnvironment: "test",
    });
    wallets.prepare(["google_pay"]);
    await flush();
    expect(await sheetOf(wallets)).toMatchObject({ status: "ready" });
  });

  it("records on the issued sheet what the authorization will be held to", async () => {
    const { wallets, sheets } = await ready();
    const options: SheetOptions = {
      ...OPTIONS,
      collect: { email: true },
      confirmation: "manual",
    };
    const result = await wallets.sheet("google_pay", options, OWNER);
    if (result.status !== "ready") throw new Error("expected a sheet");
    expect(sheets.find(result.sheet.id, OWNER)?.sheet).toMatchObject({
      wallet: "google_pay",
      connector: "stripe",
      quote: { totalPrice: "65.40", currencyCode: "USD" },
      charge: { minor: 6540, amount: 6540, shipping: 0, tax: 0, exponent: 2 },
      confirmation: "manual",
      collect: { email: true },
      isValidationFailed: false,
    });
  });
});
