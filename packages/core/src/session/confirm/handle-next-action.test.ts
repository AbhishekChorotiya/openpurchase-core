// Tests for handleNextAction: continuing a server-confirmed payment, its statuses, one flight and the end of the session.
import { describe, expect, it } from "vitest";

import type { PaymentSummary } from "../../domain/payment.js";
import { ok } from "../../lib/result.js";
import type { BackendMessage } from "../../ports/next-action-presenter.js";
import {
  authentication,
  BANK_URL,
  ddc,
  flowEnds,
  logged,
  open,
  PAYMENT,
  redirect,
  start,
  threeDs,
  update,
} from "./next-action.fixtures.js";

const PENDING: PaymentSummary = { ...PAYMENT, status: "requires_customer_action" };
const poll: BackendMessage = { kind: "poll_status", pollId: "poll_1", frequency: 3, delaySecs: 2 };

describe("handleNextAction", () => {
  it("reads the stored payment once, without force_sync, and runs its redirect", async () => {
    const harness = start({ isNextActionRun: true, payment: PENDING, retrieve: [ok(redirect())] });
    await harness.clock.advance(30_000);

    expect(harness.retrieves[0]).toEqual({ forceSync: false });
    expect(harness.confirms).toEqual([]);
    expect(harness.navigations).toEqual([{ url: BANK_URL, reason: "redirect_to_url" }]);
    expect(await harness.result).toMatchObject({ status: "unknown" });
    expect(flowEnds(harness.events)).toBe(1);
  });

  it("goes through 3DS to the final status", async () => {
    const harness = start({
      isNextActionRun: true,
      payment: PENDING,
      retrieve: [ok(threeDs()), ok(update("succeeded"))],
      method: [{ kind: "completed" }],
      authenticate: [authentication("Y")],
      authorize: [{ kind: "message", message: poll }],
      polls: [ok("completed")],
    });
    expect(await harness.result).toMatchObject({
      status: "succeeded",
      payment: { id: PAYMENT.id, status: "succeeded" },
    });
    expect(harness.authenticateCalls).toEqual(["Y"]);
    expect(logged(harness, "payment.confirm.started")).toEqual([
      { "openpurchase.payment_method.type": "none", trigger: "next_action" },
    ]);
    expect(logged(harness, "payment.confirm.completed")).toHaveLength(1);
  });

  it("resolves a payment that is processing without any action", async () => {
    const harness = start({
      isNextActionRun: true,
      payment: PENDING,
      retrieve: [ok(update("processing"))],
    });
    expect(await harness.result).toMatchObject({
      status: "processing",
      payment: { status: "processing" },
    });
    expect(harness.navigations).toEqual([]);
    expect(flowEnds(harness.events)).toBe(1);
  });

  it("resolves a failed payment with its decline", async () => {
    const harness = start({
      isNextActionRun: true,
      payment: PENDING,
      retrieve: [ok(update("failed"))],
    });
    expect(await harness.result).toMatchObject({
      status: "failed",
      error: { code: "payment_failed" },
    });
  });

  it("answers requires_payment_method with next_action_not_pending, not retryable", async () => {
    const harness = start({
      isNextActionRun: true,
      payment: PENDING,
      retrieve: [ok(update("requires_payment_method"))],
    });
    const result = await harness.result;
    expect(result).toMatchObject({
      status: "requires_payment_method",
      payment: { status: "requires_payment_method" },
      error: { type: "payment_error", code: "next_action_not_pending", isRetryable: false },
    });
    expect(flowEnds(harness.events)).toBe(1);
  });

  it("answers a failed read with its error and ends the flow", async () => {
    const harness = start({ isNextActionRun: true, payment: PENDING, retrieve: [open()] });
    expect(await harness.result).toMatchObject({
      status: "failed",
      error: { code: "network_timeout", isRetryable: true },
    });
    expect(flowEnds(harness.events)).toBe(1);
  });

  describe("return URL", () => {
    it("drops an unusable one as a value and still runs the action", async () => {
      const harness = start({
        isNextActionRun: true,
        payment: { ...PENDING, returnUrl: "http://merchant.test/return" },
        retrieve: [ok(redirect())],
      });
      await harness.clock.advance(30_000);

      expect(harness.navigations).toEqual([{ url: BANK_URL, reason: "redirect_to_url" }]);
      expect(logged(harness, "security.url_rejected")).toEqual([
        { context: "return_url", reason: "scheme" },
      ]);
      expect(await harness.result).toMatchObject({ status: "unknown" });
    });

    const bare: PaymentSummary = {
      id: PAYMENT.id,
      status: "requires_customer_action",
      amount: PAYMENT.amount,
      kind: "payment",
    };
    it.each([
      { name: "a usable one", payment: PENDING },
      { name: "none", payment: bare },
    ])("logs nothing for $name", async ({ payment }) => {
      const harness = start({
        isNextActionRun: true,
        payment,
        retrieve: [ok(update("processing"))],
      });
      await harness.result;
      expect(logged(harness, "security.url_rejected")).toEqual([]);
    });
  });

  describe("the session", () => {
    it("returns expired without reading the payment when the session expired", async () => {
      const harness = start({ isNextActionRun: true, payment: PENDING, phase: "expired" });
      expect(await harness.result).toMatchObject({
        status: "expired",
        error: { code: "session_expired" },
      });
      expect(harness.retrieves).toEqual([]);
    });

    it("returns the result of a completed payment without reading it again", async () => {
      const harness = start({
        isNextActionRun: true,
        payment: { ...PAYMENT, status: "succeeded" },
        phase: "completed",
      });
      expect(await harness.result).toMatchObject({ status: "succeeded" });
      expect(harness.retrieves).toEqual([]);
    });

    it("throws flow_in_progress while a confirm, a refresh or a sheet runs, and sends no event", async () => {
      for (const phase of ["busy", "refreshing"] as const) {
        const harness = start({ isNextActionRun: true, payment: PENDING, phase });
        await expect(harness.result).rejects.toMatchObject({ code: "flow_in_progress" });
        expect(harness.events).toEqual([]);
        expect(harness.retrieves).toEqual([]);
      }
    });

    it("throws session_destroyed for a destroyed session", async () => {
      const harness = start({ isNextActionRun: true, payment: PENDING, phase: "destroyed" });
      await expect(harness.result).rejects.toMatchObject({ code: "session_destroyed" });
    });

    it("cancels the action when the engine is destroyed during it", async () => {
      const harness = start({
        isNextActionRun: true,
        payment: PENDING,
        retrieve: [ok(ddc())],
        ddc: ["never"],
      });
      await harness.clock.advance(10);
      harness.abort();
      expect(await harness.result).toMatchObject({
        status: "failed",
        error: { code: "authentication_cancelled" },
      });
      expect(flowEnds(harness.events)).toBe(1);
    });
  });
});
