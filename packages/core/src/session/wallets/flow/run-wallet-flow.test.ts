// Tests for the express checkout flow with fakes and a clock that only moves when told: the sheet deadline, zero
// charge before the request, an unknown outcome after it, single flight and what the host and the logs may see.
import { describe, expect, it, vi } from "vitest";

import type { ApiFailure } from "../../../api/failures/map-api-failure.js";
import type { PaymentsGateway } from "../../../api/gateway/payments.js";
import type { PaymentUpdate } from "../../../api/readers/payment.js";
import { collectedWrites } from "../../../api/requests/confirm/collected-writes.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { spec } from "../../../forms/forms.fixtures.js";
import { markSensitive, revealSensitive } from "../../../lib/brand.js";
import type { ClockPort } from "../../../ports/clock.js";
import type { Logger } from "../../../telemetry/logger.js";
import type { ApplePayAuthorization } from "../apple-pay/apple-authorization.js";
import type { GooglePayAuthorization } from "../google-pay/google-authorization.js";
import type { CollectOptions, Confirmation } from "../sheet/sheet-options.js";
import type { ResumeInput } from "../sheet/sheet-machine.js";
import type { WalletAuthorization, WalletCompletion } from "../adapters/wallet-adapters.js";
import {
  RECHECK_TIMEOUT_MS,
  runWalletFlow,
  type WalletFlowOutcome,
  type WalletFlowPort,
} from "./run-wallet-flow.js";
import {
  createConfirmFixture,
  deferred,
  type FixtureOptions,
  flush,
  transportFailure,
} from "./wallets.fixtures.js";
import { appleEntry, googleEntry, paymentUpdate } from "../sheet/wallet-entries.fixtures.js";

// Customer data the flow must never log or hand to the sheet's reply.
// The flow's limits: the deadline of a sheet in its callback, a held popup sheet and Apple's one budget.
const SHEET_DEADLINE_MS = 20_000;
const HOLD_MS = 60_000;
const SHEET_BUDGET_MS = 25_000;

const SENTINELS = ["tok_SENTINEL", "sentinel.jane@example.test", "1 Sentinel Way", "Sentinel Jane"];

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

const appleAuthorization: ApplePayAuthorization = {
  paymentData: '{"version":"EC_v1","data":"tok_SENTINEL"}',
  paymentMethod: { displayName: "Visa 1111", network: "Visa", type: "debit" },
  transactionIdentifier: "txn_1",
  billingContact: { givenName: "Sentinel", familyName: "Jane", addressLines: ["1 Sentinel Way"] },
  shippingContact: { emailAddress: "sentinel.jane@example.test" },
};

const SUCCEEDED: PaymentUpdate = paymentUpdate({ status: "succeeded" });

// An E5 or E4 that never answers on its own and fails when its signal aborts, like the real client.
const hangingUntilAborted = (
  options: { signal?: AbortSignal | undefined } | undefined,
): Promise<Result<never, ApiFailure>> =>
  new Promise((resolve) => {
    options?.signal?.addEventListener("abort", () => {
      resolve(transportFailure());
    });
  });

function setup(
  over: FixtureOptions & {
    sheetId?: string;
    wallet?: "google_pay" | "apple_pay";
    isValidationFailed?: boolean;
    confirmation?: Confirmation;
    collect?: CollectOptions;
  } = {},
) {
  const { confirm, sheets, ...fixture } = createConfirmFixture(over);
  const { sheet } = googleEntry();
  const wallet = over.wallet ?? "google_pay";
  const apple = appleEntry().sheet;
  const issued = {
    id: "sheet-1",
    wallet,
    connector: "stripe",
    isValidationFailed: over.isValidationFailed ?? false,
    quote:
      wallet === "apple_pay"
        ? { totalPrice: apple.totalAmount, currencyCode: apple.currencyCode }
        : { totalPrice: sheet.totalPrice, currencyCode: sheet.currencyCode },
    charge: { minor: 6540, amount: 6540, shipping: 0, tax: 0, exponent: 2 as const },
    confirmation: over.confirmation ?? "auto",
    collect: over.collect ?? {},
  };
  const owner = "link-1";
  sheets.issue(issued, owner);
  const isHeld = (): boolean => sheets.find(issued.id, owner)?.state.type === "held";
  // Whether the sheet still keeps a click, a refresh and a merchant confirm out.
  const isOccupied = (): boolean => sheets.isOccupied();
  let heldCalls = 0;
  let holdId = "";
  const link = new AbortController();
  const replies: WalletCompletion[] = [];
  const flow: string[] = [];
  const run = (
    input: { sheetId?: string; owner?: string; authorization?: WalletAuthorization } = {},
  ): Promise<WalletFlowOutcome> =>
    runWalletFlow(
      { confirm, sheets },
      {
        sheetId: input.sheetId ?? over.sheetId ?? "sheet-1",
        owner: input.owner ?? owner,
        ...(input.authorization ??
          (wallet === "apple_pay"
            ? { wallet, authorization: markSensitive(appleAuthorization) }
            : { wallet, authorization: markSensitive(AUTHORIZATION) })),
      },
      {
        reply: (completion) => replies.push(completion),
        signal: link.signal,
        flow: (state) => flow.push(state),
        held: (id) => {
          heldCalls += 1;
          holdId = id;
        },
      },
    );
  return {
    ...fixture,
    confirm,
    link,
    replies,
    flow,
    run,
    sheets,
    isHeld,
    isOccupied,
    held: () => heldCalls,
    resumeHold: (resume: ResumeInput = {}) => sheets.resume(holdId, resume),
    holdId: () => holdId,
  };
}

const expectNoPii = (...values: unknown[]): void => {
  const text = JSON.stringify(values);
  for (const sentinel of SENTINELS) expect(text).not.toContain(sentinel);
};

describe("runWalletFlow", () => {
  it("pays with the sheet's token and connector, and tells the sheet SUCCESS", async () => {
    const { run, confirmCalls, retrieveCalls, replies, flow, events, logs, isOccupied } = setup();
    const outcome = await run();
    expect(outcome).toMatchObject({ kind: "result", result: { status: "succeeded" } });
    expect(replies).toEqual([{ transactionState: "SUCCESS" }]);
    expect(flow).toEqual(["started", "ended"]);
    expect(events.map((event) => event.type)).toEqual(["flow.start", "flow.end"]);
    expect(isOccupied()).toBe(false);
    expect(confirmCalls).toHaveLength(1);
    expect(confirmCalls[0]).toMatchObject({
      method: { kind: "wallet", connector: "stripe", row: { type: "google_pay" } },
      saveConsent: { isChecked: false },
    });
    // The recheck is one short attempt.
    expect(retrieveCalls).toEqual([{ forceSync: false, isSingleAttempt: true }]);
    expect(logs.map((log) => log.name)).toContain("wallet.sheet.authorized");
    expectNoPii(logs, replies);
  });

  it("closes the Google sheet with the catalog text for a failed wallet payment", async () => {
    const declined = paymentUpdate({ status: "failed", declineMessage: "backend text" });
    const { run, replies } = setup({ confirmPayment: () => Promise.resolve(ok(declined)) });
    const outcome = await run();
    expect(outcome).toMatchObject({ kind: "result", result: { status: "failed" } });
    expect(replies).toEqual([
      {
        transactionState: "ERROR",
        error: {
          intent: "PAYMENT_AUTHORIZATION",
          reason: "OTHER_ERROR",
          message: "msg:payment_failed",
        },
      },
    ]);
  });

  it("keeps the sheet's hold after a decline that leaves the sheet open, and ends it at a final answer", async () => {
    const declined = paymentUpdate({ status: "requires_payment_method", declineMessage: "x" });
    const { run, replies, isOccupied, confirmCalls } = setup({
      confirmPayment: () => Promise.resolve(ok(declined)),
    });
    await run();
    expect(replies).toMatchObject([{ error: { reason: "PAYMENT_DATA_INVALID" } }]);
    expect(isOccupied()).toBe(true);
    expect(confirmCalls).toHaveLength(1);
  });

  it("closes the sheet with SUCCESS before a next action runs, then reports the real result", async () => {
    const needsAction: PaymentUpdate = {
      ...paymentUpdate({ status: "requires_customer_action" }),
      nextAction: { kind: "unsupported", type: "qr_code_information" },
    };
    const { run, replies } = setup({ confirmPayment: () => Promise.resolve(ok(needsAction)) });
    const outcome = await run();
    expect(replies).toEqual([{ transactionState: "SUCCESS" }]);
    expect(outcome).toMatchObject({
      kind: "result",
      result: { status: "failed", error: { code: "next_action_unsupported" } },
    });
  });

  describe("contacts", () => {
    it("reach the confirm as form values the field config lists, and nothing else", async () => {
      const { run, confirmCalls } = setup({
        fieldSpecs: [spec("billing.address.line1")],
      });
      await run();
      const writes = confirmCalls[0]?.form ?? [];
      expect(writes.map(({ path, value }) => [path.join("."), value.reveal()])).toEqual([
        ["payment_method_data.billing.address.line1", "1 Sentinel Way"],
      ]);
    });

    it("ends with a field error and nothing sent when a required one is still missing", async () => {
      const { run, confirmCalls, replies } = setup({ fieldSpecs: [spec("billing.address.zip")] });
      const outcome = await run();
      expect(confirmCalls).toHaveLength(0);
      expect(outcome).toMatchObject({
        kind: "result",
        result: { status: "requires_payment_method", error: { code: "field_required" } },
      });
      expect(replies).toMatchObject([
        { error: { reason: "OTHER_ERROR", message: "msg:field_required" } },
      ]);
    });
  });

  describe("zero charge before the request", () => {
    it("sends nothing when the amount changed since the sheet was built", async () => {
      const changed = paymentUpdate({ shippingCost: 500, netAmount: 7040 });
      const { run, confirmCalls, replies, flow } = setup({
        retrievePayment: () => Promise.resolve(ok(changed)),
      });
      const outcome = await run();
      expect(confirmCalls).toHaveLength(0);
      expect(outcome).toMatchObject({
        kind: "result",
        result: {
          status: "requires_payment_method",
          error: { code: "wallet_amount_mismatch", isRetryable: true },
        },
      });
      expect(replies).toEqual([
        {
          transactionState: "ERROR",
          error: {
            intent: "PAYMENT_AUTHORIZATION",
            reason: "OTHER_ERROR",
            message: "msg:wallet_amount_mismatch",
          },
        },
      ]);
      expect(flow).toEqual(["started", "ended"]);
    });

    it("sends nothing when the recheck fails", async () => {
      const { run, confirmCalls, replies } = setup({
        retrievePayment: () => Promise.resolve(transportFailure()),
      });
      const outcome = await run();
      expect(confirmCalls).toHaveLength(0);
      expect(outcome).toMatchObject({ result: { error: { code: "network_timeout" } } });
      expect(replies).toHaveLength(1);
    });

    it("gives the recheck a short deadline of its own", async () => {
      const { run, confirmCalls, clock, replies } = setup({
        retrievePayment: (...[, options]) => hangingUntilAborted(options),
      });
      const running = run();
      await flush();
      clock.advance(RECHECK_TIMEOUT_MS);
      const outcome = await running;
      expect(confirmCalls).toHaveLength(0);
      expect(outcome).toMatchObject({ result: { status: "requires_payment_method" } });
      expect(replies).toHaveLength(1);
    });

    it("sends nothing when the deadline passes while the recheck is answered ok", async () => {
      const answer = deferred<Result<PaymentUpdate, ApiFailure>>();
      const reached = deferred<boolean>();
      const { run, confirmCalls, clock, replies } = setup({
        retrievePayment: () => {
          reached.resolve(true);
          return answer.promise;
        },
      });
      const running = run();
      await reached.promise;
      clock.advance(SHEET_DEADLINE_MS);
      answer.resolve(ok(paymentUpdate()));
      const outcome = await running;
      expect(confirmCalls).toHaveLength(0);
      expect(outcome).toMatchObject({ result: { status: "requires_payment_method" } });
      expect(replies).toHaveLength(1);
      expect(replies[0]).toMatchObject({ error: { message: "msg:network_timeout" } });
    });

    it("ends with nothing sent when the deadline passes before the request is built", async () => {
      const gate = deferred<boolean>();
      const { run, confirmCalls, clock, replies } = setup({
        forms: (real) => ({
          compile: async (...args) => {
            await gate.promise;
            return real.compile(...args);
          },
          dispose: () => undefined,
        }),
        retrievePayment: (...[, options]) =>
          options?.signal?.aborted === true
            ? Promise.resolve(transportFailure())
            : Promise.resolve(ok(paymentUpdate())),
      });
      const running = run();
      await flush();
      clock.advance(SHEET_DEADLINE_MS);
      // The sheet is answered at the deadline, not when the flow unwinds.
      expect(replies).toEqual([
        {
          transactionState: "ERROR",
          error: {
            intent: "PAYMENT_AUTHORIZATION",
            reason: "OTHER_ERROR",
            message: "msg:network_timeout",
          },
        },
      ]);
      gate.resolve(true);
      const outcome = await running;
      expect(confirmCalls).toHaveLength(0);
      expect(outcome).toMatchObject({ result: { status: "requires_payment_method" } });
      expect(replies).toHaveLength(1);
    });

    it("ends with nothing sent when the link closes first", async () => {
      const gate = deferred<boolean>();
      const { run, confirmCalls, link } = setup({
        forms: (real) => ({
          compile: async (...args) => {
            await gate.promise;
            return real.compile(...args);
          },
          dispose: () => undefined,
        }),
        retrievePayment: (...[, options]) =>
          options?.signal?.aborted === true
            ? Promise.resolve(transportFailure())
            : Promise.resolve(ok(paymentUpdate())),
      });
      const running = run();
      await flush();
      link.abort();
      gate.resolve(true);
      await running;
      expect(confirmCalls).toHaveLength(0);
    });
  });

  describe("an unknown outcome after the request", () => {
    it("tells the sheet at the deadline, goes on, and reports the real result once", async () => {
      const answer = deferred<Result<PaymentUpdate, ApiFailure>>();
      const { run, clock, replies, flow } = setup({ confirmPayment: () => answer.promise });
      const running = run();
      await flush();
      clock.advance(SHEET_DEADLINE_MS);
      expect(replies).toEqual([
        {
          transactionState: "ERROR",
          error: {
            intent: "PAYMENT_AUTHORIZATION",
            reason: "OTHER_ERROR",
            message: "msg:payment_outcome_unknown",
          },
        },
      ]);
      expect(flow).toEqual(["started"]);
      answer.resolve(ok(SUCCEEDED));
      const outcome = await running;
      expect(outcome).toMatchObject({ kind: "result", result: { status: "succeeded" } });
      expect(replies).toHaveLength(1);
      expect(flow).toEqual(["started", "ended"]);
    });

    it("goes on to the result when the link closes after the request was sent", async () => {
      const answer = deferred<Result<PaymentUpdate, ApiFailure>>();
      const { run, link, replies } = setup({ confirmPayment: () => answer.promise });
      const running = run();
      await flush();
      link.abort();
      expect(replies).toMatchObject([{ error: { message: "msg:payment_outcome_unknown" } }]);
      answer.resolve(ok(SUCCEEDED));
      expect(await running).toMatchObject({ result: { status: "succeeded" } });
    });
  });

  describe("single flight and stale sheets", () => {
    it.each([
      { title: "a card confirm is running", over: { state: "busy" } },
      { title: "a refresh is running", over: { isRefreshing: true } },
    ] as const)("refuses while $title, without starting a flow", async ({ over }) => {
      const { run, confirmCalls, flow, events, replies } = setup(over);
      const outcome = await run();
      expect(outcome).toMatchObject({ kind: "refused", error: { code: "wallet_unavailable" } });
      expect(confirmCalls).toHaveLength(0);
      expect(flow).toEqual([]);
      expect(events).toEqual([]);
      expect(replies).toHaveLength(1);
    });

    it.each([
      ["expired", "session_expired"],
      ["completed", "session_completed"],
      ["destroyed", "wallet_unavailable"],
    ] as const)("refuses an authorization for a %s session", async (state, code) => {
      const { run, confirmCalls } = setup({ state });
      expect(await run()).toMatchObject({ kind: "refused", error: { code } });
      expect(confirmCalls).toHaveLength(0);
    });

    it("refuses an authorization for a sheet this session did not issue", async () => {
      const { run, confirmCalls, replies } = setup();
      const outcome = await run({ sheetId: "sheet-0" });
      expect(outcome).toMatchObject({ kind: "refused", error: { code: "wallet_amount_mismatch" } });
      expect(confirmCalls).toHaveLength(0);
      expect(replies).toHaveLength(1);
    });
  });

  it("ends the flow and answers the sheet when the confirm throws", async () => {
    const { run, flow, replies, logs } = setup({
      confirmPayment: () => Promise.reject(new TypeError("boom for sentinel.jane@example.test")),
    });
    const outcome = await run();
    expect(outcome).toMatchObject({ kind: "refused", error: { code: "payment_outcome_unknown" } });
    expect(flow).toEqual(["started", "ended"]);
    expect(replies).toHaveLength(1);
    expectNoPii(logs, replies, outcome);
  });

  describe("manual confirmation", () => {
    it("returns a failure after the resume as the merchant confirm's result, not as a refusal", async () => {
      const { run, resumeHold } = setup({
        confirmation: "manual",
        confirmPayment: () => Promise.reject(new TypeError("boom")),
      });
      const running = run();
      await flush();
      void resumeHold({});
      expect(await running).toMatchObject({
        kind: "result",
        isResumed: true,
        result: { status: "unknown", error: { code: "payment_outcome_unknown" } },
      });
    });

    // The sheet reply and the lock of a held authorization: the page's host is answered at once, the lock stays.
    it("holds the token before any request, answers the host, and keeps the lock", async () => {
      const { run, isHeld, resumeHold, replies, flow, held, isOccupied, confirmCalls } = setup({
        confirmation: "manual",
      });
      const running = run();
      await flush();
      expect(isHeld()).toBe(true);
      expect(held()).toBe(1);
      expect(replies).toEqual([{ transactionState: "SUCCESS" }]);
      expect(confirmCalls).toHaveLength(0);
      expect(flow).toEqual([]);
      expect(isOccupied()).toBe(true);
      const resumed = resumeHold({});
      expect(await running).toMatchObject({
        kind: "result",
        isResumed: true,
        result: { status: "succeeded" },
      });
      expect(await resumed).toMatchObject({ status: "succeeded" });
      expect(confirmCalls).toHaveLength(1);
      expect(flow).toEqual(["started", "ended"]);
      expect(isOccupied()).toBe(false);
      expect(replies).toHaveLength(1);
      expect(isHeld()).toBe(false);
    });

    it("ends the hold at HOLD_MS with nothing sent, and a late resume finds none", async () => {
      const { run, isHeld, resumeHold, clock, isOccupied, confirmCalls, flow, logs } = setup({
        confirmation: "manual",
      });
      const running = run();
      await flush();
      clock.advance(HOLD_MS - 1);
      expect(isHeld()).toBe(true);
      expect(isOccupied()).toBe(true);
      clock.advance(1);
      expect(await running).toEqual({ kind: "expired" });
      expect(isHeld()).toBe(false);
      expect(resumeHold({})).toBeUndefined();
      expect(isOccupied()).toBe(false);
      expect(confirmCalls).toHaveLength(0);
      expect(flow).toEqual([]);
      expect(logs.map((log) => log.name)).toContain("wallet.hold.expired");
      expectNoPii(logs);
    });

    it("starts the sheet deadline at the resume, not at the authorization", async () => {
      const { run, resumeHold, clock, confirmCalls } = setup({ confirmation: "manual" });
      const running = run();
      await flush();
      clock.advance(HOLD_MS - 1_000);
      void resumeHold({});
      expect(await running).toMatchObject({ kind: "result", result: { status: "succeeded" } });
      expect(confirmCalls).toHaveLength(1);
    });

    it("refuses a second authorization during the hold and keeps the first hold and lock", async () => {
      const { run, isHeld, resumeHold, replies, isOccupied, held } = setup({
        confirmation: "manual",
      });
      const first = run();
      await flush();
      expect(await run()).toMatchObject({
        kind: "refused",
        error: { code: "wallet_unavailable", isRetryable: true },
      });
      expect(replies).toHaveLength(2);
      expect(held()).toBe(1);
      expect(isOccupied()).toBe(true);
      expect(isHeld()).toBe(true);
      void resumeHold({});
      expect(await first).toMatchObject({ kind: "result" });
    });

    it("drops the hold when the link closes, without an expiry", async () => {
      const { run, resumeHold, link, isOccupied, confirmCalls } = setup({
        confirmation: "manual",
      });
      const running = run();
      await flush();
      link.abort();
      expect(await running).toMatchObject({ kind: "refused", error: { code: "wallet_cancelled" } });
      expect(resumeHold({})).toBeUndefined();
      expect(isOccupied()).toBe(false);
      expect(confirmCalls).toHaveLength(0);
    });

    it("lets the resume win when it comes in the same turn as the expiry", async () => {
      const { run, resumeHold, clock } = setup({ confirmation: "manual" });
      const running = run();
      await flush();
      void resumeHold({});
      clock.advance(HOLD_MS);
      expect(await running).toMatchObject({ kind: "result", result: { status: "succeeded" } });
    });

    it("resumes only the hold whose id the event carried", async () => {
      const { run, sheets, holdId, resumeHold } = setup({ confirmation: "manual" });
      const running = run();
      await flush();
      expect(sheets.resume("hold_other", {})).toBeUndefined();
      expect(holdId()).toMatch(/^hold_/);
      expect(resumeHold()).toBeDefined();
      await running;
    });

    it("takes the resume only once", async () => {
      const { run, resumeHold } = setup({ confirmation: "manual" });
      const running = run();
      await flush();
      expect(resumeHold({})).toBeDefined();
      expect(resumeHold({})).toBeUndefined();
      await running;
    });

    it("sends the merchant's return url and lets its fields win over the sheet's contacts", async () => {
      const { run, resumeHold, confirmCalls } = setup({
        confirmation: "manual",
        fieldSpecs: [spec("billing.address.line1")],
      });
      const running = run();
      await flush();
      void resumeHold({
        returnUrl: "https://merchant.test/back",
        fields: markSensitive({ "billing.address.line1": "2 Merchant Way" }),
      });
      await running;
      expect(confirmCalls[0]?.returnUrl).toBe("https://merchant.test/back");
      expect(
        (confirmCalls[0]?.form ?? []).map(({ path, value }) => [path.join("."), value.reveal()]),
      ).toEqual([["payment_method_data.billing.address.line1", "2 Merchant Way"]]);
    });

    it("gives the resuming confirm a retryable value when the flow fails before the request", async () => {
      const { run, resumeHold } = setup({
        confirmation: "manual",
        retrievePayment: () => Promise.resolve(transportFailure()),
      });
      const running = run();
      await flush();
      const resumed = resumeHold({});
      expect(await resumed).toMatchObject({
        status: "requires_payment_method",
        error: { isRetryable: true },
      });
      expect(await running).toMatchObject({ kind: "result", isResumed: true });
    });

    it("logs the hold's duration from elapsed time, whatever the wall clock does meanwhile", async () => {
      const { run, resumeHold, logs, clock } = setup({ confirmation: "manual" });
      const running = run();
      await flush();
      clock.advance(5_000);
      // The wall clock steps an hour and back while the hold waits: elapsed time is what counts.
      clock.step(3_600_000);
      clock.advance(2_000);
      clock.step(-7_200_000);
      void resumeHold({});
      await running;
      expect(logs.find((log) => log.name === "wallet.hold.resumed")?.attributes).toEqual({
        "openpurchase.wallet.type": "google_pay",
        duration_ms: 7_000,
      });
    });

    it("never logs or replies a customer value", async () => {
      const { run, resumeHold, logs, replies } = setup({ confirmation: "manual" });
      const running = run();
      await flush();
      void resumeHold({});
      const outcome = await running;
      expectNoPii(logs, replies, outcome);
      expect(logs.map((log) => log.name)).toEqual(
        expect.arrayContaining(["wallet.hold.started", "wallet.hold.resumed"]),
      );
    });
  });

  describe("collect", () => {
    const paths = (form: readonly { path: readonly (string | number)[] }[] | undefined) =>
      (form ?? []).map(({ path }) => path.join(".")).sort();
    // What the confirm builder writes into the body: the form's writes and the collected contacts the form did not write.
    const bodyWrites = (call: Parameters<PaymentsGateway["confirmPayment"]>[0] | undefined) => [
      ...(call?.form ?? []),
      ...collectedWrites(call?.collected, call?.form ?? []),
    ];

    it("writes the collected email and addresses even where the form lists nothing", async () => {
      const { run, confirmCalls } = setup({
        collect: { email: true, billingAddress: true, shippingAddress: true },
      });
      await run();
      expect(paths(bodyWrites(confirmCalls[0]))).toEqual(
        [
          "email",
          "payment_method_data.billing.address.country",
          "payment_method_data.billing.address.first_name",
          "payment_method_data.billing.address.last_name",
          "payment_method_data.billing.address.line1",
        ].sort(),
      );
    });

    it("writes nothing that was not collected, and never a customer id", async () => {
      const { run, confirmCalls } = setup({ collect: { email: true } });
      await run();
      expect(paths(bodyWrites(confirmCalls[0]))).toEqual(["email"]);
      expect(JSON.stringify(paths(bodyWrites(confirmCalls[0])))).not.toContain("customer");
    });

    it("leaves a target the form writes to the form", async () => {
      const { run, confirmCalls } = setup({
        collect: { billingAddress: true },
        fieldSpecs: [spec("billing.address.line1")],
      });
      await run();
      const writes = bodyWrites(confirmCalls[0]);
      expect(
        writes.filter(({ path }) => path.join(".").endsWith("billing.address.line1")),
      ).toHaveLength(1);
      expect(paths(writes)).toContain("payment_method_data.billing.address.first_name");
    });

    it("writes nothing without collect", async () => {
      const { run, confirmCalls } = setup();
      await run();
      expect(confirmCalls[0]?.form).toBeUndefined();
      expect(bodyWrites(confirmCalls[0])).toEqual([]);
    });
  });
});

// Apple's sheet stays open until the payment ends, so everything after the authorization runs on one budget and the sheet
// is told the real result, never an early success.
describe("runWalletFlow with a sheet that stays open (Apple Pay)", () => {
  const opened = { wallet: "apple_pay", isValidationFailed: false } as const;

  it("pays with the token as the backend reads it, and tells the sheet success after the result", async () => {
    const { run, confirmCalls, replies, flow } = setup({
      ...opened,
      fieldSpecs: [spec("billing.address.line1"), spec("billing.address.first_name")],
    });
    const outcome = await run();
    expect(outcome).toMatchObject({ kind: "result", result: { status: "succeeded" } });
    expect(replies).toEqual([{ status: "success" }]);
    expect(flow).toEqual(["started", "ended"]);
    const [call] = confirmCalls;
    expect(call).toMatchObject({ method: { kind: "wallet", row: { type: "apple_pay" } } });
    if (call?.method.kind !== "wallet") throw new Error("expected a wallet confirm");
    expect(revealSensitive(call.method.payment)).toEqual({
      wallet: "apple_pay",
      data: {
        paymentData: appleAuthorization.paymentData,
        paymentMethod: { displayName: "Visa 1111", network: "Visa", type: "debit" },
        transactionIdentifier: "txn_1",
      },
    });
    // The contacts reach the confirm as form values, not in the token.
    expect((call.form ?? []).map(({ path, value }) => [path.join("."), value.reveal()])).toEqual([
      ["payment_method_data.billing.address.line1", "1 Sentinel Way"],
      ["payment_method_data.billing.address.first_name", "Sentinel"],
    ]);
  });

  it("tells the sheet a failure with the catalog text, and closes it", async () => {
    const declined = paymentUpdate({ status: "failed", declineMessage: "backend text" });
    const { run, replies, isOccupied } = setup({
      ...opened,
      confirmPayment: () => Promise.resolve(ok(declined)),
    });
    expect(await run()).toMatchObject({ kind: "result", result: { status: "failed" } });
    expect(replies).toEqual([
      { status: "failure", errors: [{ code: "unknown", message: "msg:payment_failed" }] },
    ]);
    expect(isOccupied()).toBe(false);
  });

  it("closes the sheet with success before a next action runs, then reports the real result", async () => {
    const needsAction: PaymentUpdate = {
      ...paymentUpdate({ status: "requires_customer_action" }),
      nextAction: { kind: "unsupported", type: "qr_code_information" },
    };
    const { run, replies } = setup({
      ...opened,
      confirmPayment: () => Promise.resolve(ok(needsAction)),
    });
    const outcome = await run();
    expect(replies).toEqual([{ status: "success" }]);
    expect(outcome).toMatchObject({ result: { error: { code: "next_action_unsupported" } } });
  });

  it("runs the whole flow on the one budget from the authorization", async () => {
    const answer = deferred<Result<PaymentUpdate, ApiFailure>>();
    const { run, clock, replies } = setup({ ...opened, confirmPayment: () => answer.promise });
    const running = run();
    await flush();
    clock.advance(SHEET_BUDGET_MS - 1);
    expect(replies).toEqual([]);
    clock.advance(1);
    expect(replies).toEqual([
      {
        status: "failure",
        errors: [{ code: "unknown", message: "msg:payment_outcome_unknown" }],
      },
    ]);
    answer.resolve(ok(SUCCEEDED));
    expect(await running).toMatchObject({ result: { status: "succeeded" } });
  });

  it("writes what `collect` asked for from Apple's contacts: the email, the billing address, no phone", async () => {
    const { run, confirmCalls } = setup({
      ...opened,
      collect: { email: true, billingAddress: true, shippingAddress: true },
    });
    await run();
    const writes = [
      ...(confirmCalls[0]?.form ?? []),
      ...collectedWrites(confirmCalls[0]?.collected, confirmCalls[0]?.form ?? []),
    ].map(({ path, value }) => [path.join("."), value.reveal()]);
    expect(writes).toEqual(
      expect.arrayContaining([
        ["email", "sentinel.jane@example.test"],
        ["payment_method_data.billing.address.line1", "1 Sentinel Way"],
        ["payment_method_data.billing.address.last_name", "Jane"],
      ]),
    );
    expect(JSON.stringify(writes)).not.toContain("phone");
    expect(JSON.stringify(writes)).not.toContain("customer");
  });

  describe("manual confirmation", () => {
    it("holds the token with the sheet still open: no answer until the payment ends", async () => {
      const { run, isHeld, resumeHold, replies, held, isOccupied, confirmCalls } = setup({
        ...opened,
        confirmation: "manual",
      });
      const running = run();
      await flush();
      expect(isHeld()).toBe(true);
      expect(held()).toBe(1);
      expect(replies).toEqual([]);
      expect(isOccupied()).toBe(true);
      expect(confirmCalls).toHaveLength(0);
      void resumeHold({});
      expect(await running).toMatchObject({ kind: "result", isResumed: true });
      expect(replies).toEqual([{ status: "success" }]);
      expect(confirmCalls).toHaveLength(1);
      expect(isOccupied()).toBe(false);
    });

    it("gives the hold, the recheck and the confirm one budget, not a deadline after the resume", async () => {
      const answer = deferred<Result<PaymentUpdate, ApiFailure>>();
      const { run, resumeHold, clock, replies, confirmCalls } = setup({
        ...opened,
        confirmation: "manual",
        confirmPayment: () => answer.promise,
      });
      const running = run();
      await flush();
      clock.advance(SHEET_BUDGET_MS - 2_000);
      void resumeHold({});
      await flush();
      expect(confirmCalls).toHaveLength(1);
      // The budget ends two seconds after the resume, not SHEET_DEADLINE_MS later.
      clock.advance(2_000);
      expect(replies).toMatchObject([{ status: "failure" }]);
      answer.resolve(ok(SUCCEEDED));
      expect(await running).toMatchObject({ result: { status: "succeeded" } });
    });

    it("stops a resume that arrives too late for the recheck, with nothing sent", async () => {
      const { run, resumeHold, clock, confirmCalls, replies } = setup({
        ...opened,
        confirmation: "manual",
        retrievePayment: (...[, options]) => hangingUntilAborted(options),
      });
      const running = run();
      await flush();
      clock.advance(SHEET_BUDGET_MS - 1_000);
      void resumeHold({});
      await flush();
      clock.advance(1_000);
      expect(await running).toMatchObject({ result: { status: "requires_payment_method" } });
      expect(confirmCalls).toHaveLength(0);
      expect(replies).toMatchObject([{ status: "failure" }]);
    });

    it("tells the sheet a failure when nobody confirms in time, with nothing sent", async () => {
      const { run, isHeld, resumeHold, clock, replies, isOccupied, confirmCalls, logs } = setup({
        ...opened,
        confirmation: "manual",
      });
      const running = run();
      await flush();
      clock.advance(SHEET_BUDGET_MS);
      expect(await running).toEqual({ kind: "expired" });
      expect(replies).toEqual([
        { status: "failure", errors: [{ code: "unknown", message: "msg:wallet_cancelled" }] },
      ]);
      expect(isHeld()).toBe(false);
      expect(resumeHold({})).toBeUndefined();
      expect(isOccupied()).toBe(false);
      expect(confirmCalls).toHaveLength(0);
      expect(logs.map((log) => log.name)).toContain("wallet.hold.expired");
    });

    it("answers a refused second authorization and keeps the first hold", async () => {
      const { run, isHeld, resumeHold, replies } = setup({ ...opened, confirmation: "manual" });
      const first = run();
      await flush();
      expect(await run()).toMatchObject({ kind: "refused", error: { code: "wallet_unavailable" } });
      expect(replies).toHaveLength(1);
      expect(isHeld()).toBe(true);
      void resumeHold({});
      await first;
    });
  });

  describe("a sheet that is not the authorization's", () => {
    it("refuses a payment on a sheet whose merchant validation failed, with the setup error", async () => {
      const { run, confirmCalls, replies } = setup({ ...opened, isValidationFailed: true });
      expect(await run()).toMatchObject({
        kind: "refused",
        error: { code: "wallet_setup_failed", isRetryable: false },
      });
      expect(confirmCalls).toHaveLength(0);
      expect(replies).toEqual([
        { status: "failure", errors: [{ code: "unknown", message: "msg:wallet_setup_failed" }] },
      ]);
    });

    it("refuses an authorization of another wallet than the sheet was built for", async () => {
      const { run, confirmCalls } = setup();
      const outcome = await run({
        authorization: { wallet: "apple_pay", authorization: markSensitive(appleAuthorization) },
      });
      expect(outcome).toMatchObject({ kind: "refused", error: { code: "wallet_amount_mismatch" } });
      expect(confirmCalls).toHaveLength(0);
    });
  });
});

const googleInput = {
  wallet: "google_pay",
  sheetId: "sheet-1",
  owner: "link-1",
  authorization: markSensitive(AUTHORIZATION),
} as const;

// A port that records, for a test that needs its own `confirm`, `held` or `flow`.
function recordingPort(over: Partial<WalletFlowPort> = {}) {
  const replies: WalletCompletion[] = [];
  const port: WalletFlowPort = {
    reply: (completion) => replies.push(completion),
    signal: new AbortController().signal,
    flow: () => undefined,
    held: () => undefined,
    ...over,
  };
  return { port, replies };
}

// The flow's own timers on the injected clock: what is still armed (the sheet registry keeps the fixture's clock).
function countedClock(clock: ClockPort) {
  const armed = new Set<unknown>();
  const counted: ClockPort = {
    now: () => clock.now(),
    setTimeout: (callback, ms) => {
      const handle: unknown = clock.setTimeout(() => {
        armed.delete(handle);
        callback();
      }, ms);
      armed.add(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      armed.delete(handle);
      clock.clearTimeout(handle);
    },
  };
  return { clock: counted, armed: () => armed.size };
}

describe("what a refusal tells the sheet and the merchant", () => {
  it.each([
    ["expired", "session_expired"],
    ["completed", "session_completed"],
    ["destroyed", "wallet_unavailable"],
  ] as const)("is not retryable for a %s session", async (state, code) => {
    const { run, replies, logs } = setup({ state });
    expect(await run()).toMatchObject({ kind: "refused", error: { code, isRetryable: false } });
    expect(replies).toHaveLength(1);
    expect(logs).toEqual([]);
  });

  it("is retryable for a sheet that is unknown or built for another wallet", async () => {
    const unknown = setup();
    expect(await unknown.run({ sheetId: "sheet-0" })).toMatchObject({
      error: { code: "wallet_amount_mismatch", isRetryable: true },
    });
    const other = setup();
    const outcome = await other.run({
      authorization: { wallet: "apple_pay", authorization: markSensitive(appleAuthorization) },
    });
    expect(outcome).toMatchObject({ error: { isRetryable: true } });
    expect(unknown.logs).toEqual([]);
  });

  it.each([
    { title: "the first is paying", confirmation: "auto" },
    { title: "the merchant's confirm is paying", confirmation: "manual" },
  ] as const)(
    "is unavailable, whatever it holds, while $title on the same sheet",
    async ({ confirmation }) => {
      const answer = deferred<Result<PaymentUpdate, ApiFailure>>();
      const { run, resumeHold, confirmCalls, replies } = setup({
        confirmation,
        confirmPayment: () => answer.promise,
      });
      const first = run();
      await flush();
      if (confirmation === "manual") void resumeHold({});
      await flush();
      // Another wallet's data would be a mismatch on a free sheet: the running payment is told apart first.
      expect(
        await run({
          authorization: { wallet: "apple_pay", authorization: markSensitive(appleAuthorization) },
        }),
      ).toMatchObject({
        kind: "refused",
        error: { code: "wallet_unavailable", isRetryable: true },
      });
      answer.resolve(ok(SUCCEEDED));
      expect(await first).toMatchObject({ kind: "result", result: { status: "succeeded" } });
      expect(confirmCalls).toHaveLength(1);
      expect(replies).toHaveLength(2);
    },
  );

  it("is unavailable while the sheet's order request is out, and nothing is sent", async () => {
    const { run, sheets, confirmCalls, replies } = setup();
    sheets.beginOrder("sheet-1", new AbortController().signal);
    expect(await run()).toMatchObject({ kind: "refused", error: { code: "wallet_unavailable" } });
    expect(confirmCalls).toHaveLength(0);
    expect(replies).toHaveLength(1);
  });

  it("never pays a manual sheet that cannot be held: destroyed as the authorization is logged", async () => {
    const { confirm, sheets, confirmCalls } = setup({ confirmation: "manual" });
    const logger: Logger = {
      ...confirm.logger,
      log: (name) => {
        if (name === "wallet.sheet.authorized") sheets.dispose();
      },
    };
    let holds = 0;
    const { port, replies } = recordingPort({ held: () => (holds += 1) });
    expect(
      await runWalletFlow({ confirm: { ...confirm, logger }, sheets }, googleInput, port),
    ).toMatchObject({ kind: "refused", error: { code: "wallet_unavailable" } });
    expect(holds).toBe(0);
    expect(confirmCalls).toHaveLength(0);
    expect(replies).toHaveLength(1);
  });
});

describe("what happens in the authorization's own turn", () => {
  it("takes the sheet, tells the link and starts the session's flow before anything is awaited", async () => {
    const { run, flow, events, isOccupied, replies } = setup();
    const running = run();
    expect(isOccupied()).toBe(true);
    expect(flow).toEqual(["started"]);
    expect(events).toEqual([{ type: "flow.start" }]);
    expect(replies).toEqual([]);
    await running;
  });

  it("answers the closed sheet and announces the hold before anything is awaited", async () => {
    const { run, held, replies, isHeld, resumeHold } = setup({ confirmation: "manual" });
    const running = run();
    expect(held()).toBe(1);
    expect(isHeld()).toBe(true);
    expect(replies).toEqual([{ transactionState: "SUCCESS" }]);
    void resumeHold({});
    await running;
  });

  it("keeps a resume made from inside the hold's announcement", async () => {
    const { confirm, sheets, confirmCalls } = setup({ confirmation: "manual" });
    const { port } = recordingPort({ held: (holdId) => void sheets.resume(holdId, {}) });
    expect(await runWalletFlow({ confirm, sheets }, googleInput, port)).toMatchObject({
      kind: "result",
      isResumed: true,
      result: { status: "succeeded" },
    });
    expect(confirmCalls).toHaveLength(1);
  });

  it("reports an unattended payment as not resumed", async () => {
    const { run } = setup();
    expect(await run()).toMatchObject({ kind: "result", isResumed: false });
  });
});

describe("the recheck, before the request", () => {
  const noTotal: PaymentUpdate = {
    status: "requires_confirmation",
    amount: 6540,
    currency: "USD",
  };

  it.each([
    {
      title: "carries a surcharge",
      changed: paymentUpdate({ surchargeAmount: 100, netAmount: 6640 }),
    },
    { title: "does not add up", changed: paymentUpdate({ shippingCost: 5 }) },
    { title: "has no total", changed: noTotal },
    { title: "changed its currency", changed: paymentUpdate({ currency: "EUR" }) },
  ])("sends nothing when the payment $title", async ({ changed }) => {
    const { run, confirmCalls, replies } = setup({
      retrievePayment: () => Promise.resolve(ok(changed)),
    });
    expect(await run()).toMatchObject({
      kind: "result",
      result: {
        status: "requires_payment_method",
        error: { code: "wallet_amount_mismatch", isRetryable: true },
      },
    });
    expect(confirmCalls).toHaveLength(0);
    expect(replies).toHaveLength(1);
  });

  it.each([
    {
      title: "the backend's own code",
      failure: {
        kind: "error",
        error: {
          type: "session_error",
          code: "session_expired",
          message: "x",
          isRetryable: false,
        },
      },
      code: "session_expired",
    },
    {
      title: "internal_error for an answer with no code",
      failure: { kind: "reconcile", backendCode: "IR_14" },
      code: "internal_error",
    },
  ] as const)("ends a failed recheck with $title", async ({ failure, code }) => {
    const { run, confirmCalls } = setup({ retrievePayment: () => Promise.resolve(err(failure)) });
    expect(await run()).toMatchObject({
      result: { status: "requires_payment_method", error: { code, isRetryable: true } },
    });
    expect(confirmCalls).toHaveLength(0);
  });

  it("sends nothing for a link that closed before the authorization was handled", async () => {
    const { run, link, confirmCalls } = setup();
    link.abort();
    expect(await run()).toMatchObject({ result: { status: "requires_payment_method" } });
    expect(confirmCalls).toHaveLength(0);
  });
});

describe("a flow that throws", () => {
  const failingForms: FixtureOptions["forms"] = () => ({
    compile: () => Promise.reject(new TypeError("boom for sentinel.jane@example.test")),
    dispose: () => undefined,
  });

  it("before the request is an internal error, refused and not retryable", async () => {
    const { run, replies, confirmCalls, isOccupied } = setup({ forms: failingForms });
    expect(await run()).toMatchObject({
      kind: "refused",
      error: { code: "internal_error", isRetryable: false },
    });
    expect(replies).toMatchObject([{ error: { message: "msg:internal_error" } }]);
    expect(confirmCalls).toHaveLength(0);
    expect(isOccupied()).toBe(false);
  });

  it("before the request gives a resuming merchant a value to retry with", async () => {
    const { run, resumeHold } = setup({ confirmation: "manual", forms: failingForms });
    const running = run();
    await flush();
    const resumed = resumeHold({});
    expect(await resumed).toMatchObject({
      status: "requires_payment_method",
      error: { code: "internal_error", isRetryable: true },
    });
    expect(await running).toMatchObject({ kind: "result", isResumed: true });
  });

  it.each<{ thrown: unknown; type: string }>([
    { thrown: new TypeError("sentinel.jane@example.test"), type: "TypeError" },
    { thrown: "sentinel.jane@example.test", type: "string" },
  ])("logs one error with the class alone ($type)", async ({ thrown, type }) => {
    const { confirm, sheets } = setup({
      confirmPayment: () =>
        new Promise(() => {
          throw thrown;
        }),
    });
    const logged: { attributes: unknown; level: unknown }[] = [];
    const logger: Logger = {
      ...confirm.logger,
      log: (name, attributes, level) => {
        if (name === "exception") logged.push({ attributes, level });
      },
    };
    await runWalletFlow(
      { confirm: { ...confirm, logger }, sheets },
      googleInput,
      recordingPort().port,
    );
    expect(logged).toEqual([{ attributes: { "exception.type": type }, level: "ERROR" }]);
  });
});

describe("the hold's exits and the flow's telemetry", () => {
  const walletLogs = (logs: readonly { name: string; attributes: unknown }[]) =>
    logs.filter(({ name }) => name.startsWith("wallet."));
  const attributes = { "openpurchase.wallet.type": "google_pay" };

  it.each([
    { end: "resumed", names: ["authorized", "started", "resumed"] },
    { end: "expired", names: ["authorized", "started", "expired"] },
    { end: "cancelled", names: ["authorized", "started"] },
  ] as const)("logs a $end hold in order, with the wallet", async ({ end, names }) => {
    const { run, resumeHold, clock, link, logs } = setup({ confirmation: "manual" });
    const running = run();
    await flush();
    if (end === "resumed") void resumeHold({});
    else if (end === "expired") clock.advance(HOLD_MS);
    else link.abort();
    await running;
    const full = {
      authorized: "wallet.sheet.authorized",
      started: "wallet.hold.started",
      resumed: "wallet.hold.resumed",
      expired: "wallet.hold.expired",
    };
    expect(walletLogs(logs)).toMatchObject(names.map((name) => ({ name: full[name], attributes })));
  });

  it("is a cancel that cannot be retried when the link closes during the hold", async () => {
    const { run, link } = setup({ confirmation: "manual" });
    const running = run();
    await flush();
    link.abort();
    expect(await running).toMatchObject({ error: { isRetryable: false } });
  });

  it("ends the hold at once for a link that closed before the authorization", async () => {
    const { run, link, held, isOccupied, confirmCalls } = setup({ confirmation: "manual" });
    link.abort();
    const running = run();
    expect(held()).toBe(1);
    await flush();
    expect(isOccupied()).toBe(false);
    expect(await running).toMatchObject({ kind: "refused", error: { code: "wallet_cancelled" } });
    expect(confirmCalls).toHaveLength(0);
  });

  it("stops listening to the link once the hold is over: a later close leaves the sheet alone", async () => {
    const { run, resumeHold, link, sheets } = setup({ confirmation: "manual" });
    const running = run();
    await flush();
    void resumeHold({});
    await running;
    link.abort();
    expect(sheets.find("sheet-1", "link-1")?.state.type).toBe("idle");
  });

  it("does not leave the sheet open for another try when its link closed as the flow ended", async () => {
    const invalid = paymentUpdate({ status: "requires_payment_method", declineMessage: "x" });
    const { confirm, sheets } = setup({ confirmPayment: () => Promise.resolve(ok(invalid)) });
    const link = new AbortController();
    const { port } = recordingPort({
      signal: link.signal,
      flow: (state) => {
        if (state === "ended") link.abort();
      },
    });
    await runWalletFlow({ confirm, sheets }, googleInput, port);
    expect(sheets.find("sheet-1", "link-1")?.state.type).toBe("idle");
  });

  it("keeps the sheet's other contacts beside the merchant's fields", async () => {
    const { run, resumeHold, confirmCalls } = setup({
      confirmation: "manual",
      fieldSpecs: [spec("billing.address.line1"), spec("billing.address.first_name")],
    });
    const running = run();
    await flush();
    void resumeHold({ fields: markSensitive({ "billing.address.line1": "2 Merchant Way" }) });
    await running;
    expect(
      (confirmCalls[0]?.form ?? []).map(({ path, value }) => [path.join("."), value.reveal()]),
    ).toEqual([
      ["payment_method_data.billing.address.line1", "2 Merchant Way"],
      ["payment_method_data.billing.address.first_name", "Sentinel"],
    ]);
  });
});

describe("the flow's timers", () => {
  const declined = paymentUpdate({ status: "failed", declineMessage: "x" });
  type End = "resume" | "expire" | "close" | "cancel";

  it.each<{ title: string; over: Parameters<typeof setup>[0]; end?: End }>([
    { title: "a payment", over: {} },
    { title: "a decline", over: { confirmPayment: () => Promise.resolve(ok(declined)) } },
    {
      title: "a failed recheck",
      over: { retrievePayment: () => Promise.resolve(transportFailure()) },
    },
    { title: "a throw", over: { confirmPayment: () => Promise.reject(new Error("boom")) } },
    { title: "an Apple payment", over: { wallet: "apple_pay" } },
    { title: "a resumed hold", over: { confirmation: "manual" }, end: "resume" },
    { title: "an expired hold", over: { confirmation: "manual" }, end: "expire" },
    { title: "a dropped hold", over: { confirmation: "manual" }, end: "close" },
    {
      title: "a dropped Apple hold",
      over: { confirmation: "manual", wallet: "apple_pay" },
      end: "close",
    },
    {
      title: "a closed Apple sheet",
      over: { confirmation: "manual", wallet: "apple_pay" },
      end: "cancel",
    },
  ])("are all cleared after $title, and before the link hears it ended", async ({ over, end }) => {
    const { confirm, sheets } = setup(over);
    const { clock, armed } = countedClock(confirm.clock);
    const link = new AbortController();
    const armedAtEnd: number[] = [];
    let holdId = "";
    const { port } = recordingPort({
      signal: link.signal,
      held: (id) => (holdId = id),
      flow: (state) => {
        if (state === "ended") armedAtEnd.push(armed());
      },
    });
    const input =
      over?.wallet === "apple_pay"
        ? {
            ...googleInput,
            wallet: over.wallet,
            authorization: markSensitive(appleAuthorization),
          }
        : googleInput;
    const running = runWalletFlow({ confirm: { ...confirm, clock }, sheets }, input, port);
    await flush();
    if (end === "resume") void sheets.resume(holdId, {});
    // Expiry is the sheet registry's timer, on the fixture's clock.
    if (end === "expire") sheets.dispatch("sheet-1", { type: "hold.due" });
    if (end === "close") link.abort();
    if (end === "cancel") sheets.dispatch("sheet-1", { type: "cancel" });
    await running;
    expect(armed()).toBe(0);
    expect(armedAtEnd.every((count) => count === 0)).toBe(true);
  });
});

describe("a hold whose announcement throws", () => {
  it.each([
    { title: "Google Pay", input: googleInput, replies: [{ transactionState: "SUCCESS" }] },
    {
      title: "Apple Pay",
      input: {
        ...googleInput,
        wallet: "apple_pay",
        authorization: markSensitive(appleAuthorization),
      },
      replies: [],
    },
  ] as const)(
    "leaves no timer and no link listener behind, and frees the sheet ($title)",
    async ({ input, replies: expected }) => {
      const { confirm, sheets, logs, isOccupied } = setup({
        wallet: input.wallet,
        confirmation: "manual",
      });
      const { clock, armed } = countedClock(confirm.clock);
      const link = new AbortController();
      const added = vi.spyOn(link.signal, "addEventListener");
      const removed = vi.spyOn(link.signal, "removeEventListener");
      const failure = new Error("the link is gone");
      const { port, replies } = recordingPort({
        signal: link.signal,
        held: () => {
          throw failure;
        },
      });
      await expect(
        runWalletFlow({ confirm: { ...confirm, clock }, sheets }, input, port),
      ).rejects.toBe(failure);
      expect(armed()).toBe(0);
      expect(added).toHaveBeenCalled();
      expect(removed.mock.calls.map(([, listener]) => listener)).toEqual(
        expect.arrayContaining(added.mock.calls.map(([, listener]) => listener)),
      );
      expect(isOccupied()).toBe(false);
      expect(replies).toEqual(expected);
      expect(logs.map(({ name }) => name)).toEqual([
        "wallet.sheet.authorized",
        "wallet.hold.started",
      ]);
    },
  );
});

describe("a sheet that stays open and its link", () => {
  const apple = { wallet: "apple_pay" } as const;

  it("is told the outcome is unknown when the link closes after the request", async () => {
    const answer = deferred<Result<PaymentUpdate, ApiFailure>>();
    const { run, link, replies } = setup({ ...apple, confirmPayment: () => answer.promise });
    const running = run();
    await flush();
    link.abort();
    expect(replies).toMatchObject([{ errors: [{ message: "msg:payment_outcome_unknown" }] }]);
    answer.resolve(ok(SUCCEEDED));
    await running;
  });

  it("sends nothing when the link closes before the request", async () => {
    const gate = deferred<boolean>();
    const { run, link, confirmCalls, replies } = setup({
      ...apple,
      forms: (real) => ({
        compile: async (...args) => {
          await gate.promise;
          return real.compile(...args);
        },
        dispose: () => undefined,
      }),
    });
    const running = run();
    await flush();
    link.abort();
    expect(replies).toMatchObject([{ errors: [{ message: "msg:network_timeout" }] }]);
    gate.resolve(true);
    expect(await running).toMatchObject({ result: { status: "requires_payment_method" } });
    expect(confirmCalls).toHaveLength(0);
  });
});

describe("single flight and the sheet's exits", () => {
  const apple = { wallet: "apple_pay", isValidationFailed: false } as const;

  it("ends a manual hold at once when the customer closes Apple's own sheet, and the merchant gets a cancel", async () => {
    const { run, sheets, replies, resumeHold, isOccupied } = setup({
      ...apple,
      confirmation: "manual",
    });
    const running = run();
    await flush();
    const resumed = resumeHold;
    expect(sheets.dispatch("sheet-1", { type: "cancel" })).toBeUndefined();
    expect(await running).toMatchObject({ kind: "refused", error: { code: "wallet_cancelled" } });
    expect(isOccupied()).toBe(false);
    expect(resumed()).toBeUndefined();
    expect(replies).toMatchObject([{ status: "failure" }]);
  });

  it("keeps a closed wallet's hold when its page cancels about a click the gate refused", async () => {
    const { run, sheets, resumeHold, isHeld } = setup({ confirmation: "manual" });
    const running = run();
    await flush();
    expect(sheets.dispatch("sheet-1", { type: "cancel" })).toBe("held");
    expect(isHeld()).toBe(true);
    void resumeHold({});
    expect(await running).toMatchObject({ kind: "result" });
  });

  it("refuses the authorization of a second sheet while the first is held, answering it to its page", async () => {
    const { run, sheets, replies, resumeHold } = setup({ confirmation: "manual" });
    sheets.issue(
      {
        id: "sheet-2",
        wallet: "google_pay",
        connector: "stripe",
        quote: { totalPrice: "65.40", currencyCode: "USD" },
        charge: { minor: 6540, amount: 6540, shipping: 0, tax: 0, exponent: 2 },
        confirmation: "auto",
        collect: {},
        isValidationFailed: false,
      },
      "link-2",
    );
    const first = run();
    await flush();
    expect(await run({ sheetId: "sheet-2", owner: "link-2" })).toMatchObject({
      kind: "refused",
      error: { code: "wallet_unavailable", isRetryable: true },
    });
    expect(replies).toHaveLength(2);
    expect(sheets.find("sheet-2", "link-2")?.state.type).toBe("idle");
    void resumeHold({});
    expect(await first).toMatchObject({ kind: "result" });
  });

  it("refuses a sheet of another link as an unknown sheet", async () => {
    const { run, sheets } = setup();
    expect(await run({ owner: "link-9" })).toMatchObject({
      kind: "refused",
      error: { code: "wallet_amount_mismatch" },
    });
    expect(sheets.isOccupied()).toBe(false);
  });

  it("ends the hold in the same turn as a destroyed session, without waiting for the flow", async () => {
    const { run, sheets, isOccupied } = setup({ confirmation: "manual" });
    const running = run();
    await flush();
    sheets.dispose();
    expect(isOccupied()).toBe(false);
    expect(await running).toMatchObject({ kind: "refused", error: { code: "wallet_cancelled" } });
  });

  it("answers a merchant's resume with the flow's final result, once the flow ended", async () => {
    const { run, resumeHold, flow } = setup({ confirmation: "manual" });
    const running = run();
    await flush();
    const resumed = resumeHold({});
    const outcome = await running;
    expect(flow).toEqual(["started", "ended"]);
    expect(await resumed).toBe(outcome.kind === "result" ? outcome.result : undefined);
  });

  it("leaves the sheet free when the hold's announcement throws", async () => {
    const harness = setup({ confirmation: "manual" });
    const { sheets, isOccupied, link, replies } = harness;
    const outcome = runWalletFlow(
      { confirm: harness.confirm, sheets },
      {
        wallet: "google_pay",
        sheetId: "sheet-1",
        owner: "link-1",
        authorization: markSensitive(AUTHORIZATION),
      },
      {
        reply: (completion) => replies.push(completion),
        signal: link.signal,
        flow: () => undefined,
        held: () => {
          throw new Error("the page is gone");
        },
      },
    );
    await expect(outcome).rejects.toThrow("the page is gone");
    expect(isOccupied()).toBe(false);
  });

  it("leaves the sheet free after every way the flow can end", async () => {
    const declined = paymentUpdate({ status: "failed", declineMessage: "x" });
    const scenarios: FixtureOptions[] = [
      {},
      { confirmPayment: () => Promise.resolve(ok(declined)) },
      { confirmPayment: () => Promise.reject(new Error("boom")) },
      { retrievePayment: () => Promise.resolve(transportFailure()) },
    ];
    for (const over of scenarios) {
      const { run, isOccupied } = setup(over);
      await run();
      expect(isOccupied()).toBe(false);
    }
  });

  it("keeps the sheet open for another try only while its link lives", async () => {
    const invalid = paymentUpdate({ status: "requires_payment_method", declineMessage: "x" });
    const open = setup({ confirmPayment: () => Promise.resolve(ok(invalid)) });
    await open.run();
    expect(open.sheets.find("sheet-1", "link-1")?.state.type).toBe("open");
    const closed = setup({
      confirmPayment: () => {
        closed.link.abort();
        return Promise.resolve(ok(invalid));
      },
    });
    await closed.run();
    expect(closed.isOccupied()).toBe(false);
  });
});
