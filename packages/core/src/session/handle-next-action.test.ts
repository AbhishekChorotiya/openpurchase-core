// Tests for handleNextAction: continuing a server-confirmed payment, its statuses, one flight and the end of the session.
import { describe, expect, it } from "vitest";

import type { PaymentSummary } from "../domain/payment.js";
import { ok } from "../lib/result.js";
import type { BackendMessage } from "../ports/next-action-presenter.js";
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
} from "./next-action/next-action.fixtures.js";

const PENDING: PaymentSummary = { ...PAYMENT, status: "requires_customer_action" };
const poll: BackendMessage = { kind: "poll_status", pollId: "poll_1", frequency: 3, delaySecs: 2 };

describe("handleNextAction", () => {
  it("reads the stored payment once, without force_sync, and runs its redirect", async () => {
    const h = start({ isNextActionRun: true, payment: PENDING, retrieve: [ok(redirect())] });
    await h.clock.advance(30_000);

    expect(h.retrieves[0]).toEqual({ forceSync: false });
    expect(h.confirms).toEqual([]);
    expect(h.navigations).toEqual([{ url: BANK_URL, reason: "redirect_to_url" }]);
    expect(await h.result).toMatchObject({ status: "unknown" });
    expect(flowEnds(h.events)).toBe(1);
  });

  it("goes through 3DS to the final status", async () => {
    const h = start({
      isNextActionRun: true,
      payment: PENDING,
      retrieve: [ok(threeDs()), ok(update("succeeded"))],
      method: [{ kind: "completed" }],
      authenticate: [authentication("Y")],
      authorize: [{ kind: "message", message: poll }],
      polls: [ok("completed")],
    });
    expect(await h.result).toMatchObject({
      status: "succeeded",
      payment: { id: PAYMENT.id, status: "succeeded" },
    });
    expect(h.authenticateCalls).toEqual(["Y"]);
    expect(logged(h, "payment.confirm.started")).toEqual([
      { "openpurchase.payment_method.type": "none", trigger: "next_action" },
    ]);
    expect(logged(h, "payment.confirm.completed")).toHaveLength(1);
  });

  it("resolves a payment that is processing without any action", async () => {
    const h = start({
      isNextActionRun: true,
      payment: PENDING,
      retrieve: [ok(update("processing"))],
    });
    expect(await h.result).toMatchObject({
      status: "processing",
      payment: { status: "processing" },
    });
    expect(h.navigations).toEqual([]);
    expect(flowEnds(h.events)).toBe(1);
  });

  it("resolves a failed payment with its decline", async () => {
    const h = start({
      isNextActionRun: true,
      payment: PENDING,
      retrieve: [ok(update("failed"))],
    });
    expect(await h.result).toMatchObject({
      status: "failed",
      error: { code: "payment_failed" },
    });
  });

  it("answers requires_payment_method with next_action_not_pending, not retryable", async () => {
    const h = start({
      isNextActionRun: true,
      payment: PENDING,
      retrieve: [ok(update("requires_payment_method"))],
    });
    const result = await h.result;
    expect(result).toMatchObject({
      status: "requires_payment_method",
      payment: { status: "requires_payment_method" },
      error: { type: "payment_error", code: "next_action_not_pending", isRetryable: false },
    });
    expect(flowEnds(h.events)).toBe(1);
  });

  it("answers a failed read with its error and ends the flow", async () => {
    const h = start({ isNextActionRun: true, payment: PENDING, retrieve: [open()] });
    expect(await h.result).toMatchObject({
      status: "failed",
      error: { code: "network_timeout", isRetryable: true },
    });
    expect(flowEnds(h.events)).toBe(1);
  });

  describe("return URL", () => {
    it("drops an unusable one as a value and still runs the action", async () => {
      const h = start({
        isNextActionRun: true,
        payment: { ...PENDING, returnUrl: "http://merchant.test/return" },
        retrieve: [ok(redirect())],
      });
      await h.clock.advance(30_000);

      expect(h.navigations).toEqual([{ url: BANK_URL, reason: "redirect_to_url" }]);
      expect(logged(h, "security.url_rejected")).toEqual([
        { context: "return_url", reason: "scheme" },
      ]);
      expect(await h.result).toMatchObject({ status: "unknown" });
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
      const h = start({
        isNextActionRun: true,
        payment,
        retrieve: [ok(update("processing"))],
      });
      await h.result;
      expect(logged(h, "security.url_rejected")).toEqual([]);
    });
  });

  describe("the session", () => {
    it("returns expired without reading the payment when the session expired", async () => {
      const h = start({ isNextActionRun: true, payment: PENDING, phase: "expired" });
      expect(await h.result).toMatchObject({
        status: "expired",
        error: { code: "session_expired" },
      });
      expect(h.retrieves).toEqual([]);
    });

    it("returns the result of a completed payment without reading it again", async () => {
      const h = start({
        isNextActionRun: true,
        payment: { ...PAYMENT, status: "succeeded" },
        phase: "completed",
      });
      expect(await h.result).toMatchObject({ status: "succeeded" });
      expect(h.retrieves).toEqual([]);
    });

    it("throws flow_in_progress while a confirm, a refresh or a sheet runs, and sends no event", async () => {
      for (const phase of ["busy", "refreshing"] as const) {
        const h = start({ isNextActionRun: true, payment: PENDING, phase });
        await expect(h.result).rejects.toMatchObject({ code: "flow_in_progress" });
        expect(h.events).toEqual([]);
        expect(h.retrieves).toEqual([]);
      }
    });

    it("throws session_destroyed for a destroyed session", async () => {
      const h = start({ isNextActionRun: true, payment: PENDING, phase: "destroyed" });
      await expect(h.result).rejects.toMatchObject({ code: "session_destroyed" });
    });

    it("cancels the action when the engine is destroyed during it", async () => {
      const h = start({
        isNextActionRun: true,
        payment: PENDING,
        retrieve: [ok(ddc())],
        ddc: ["never"],
      });
      await h.clock.advance(10);
      h.abort();
      expect(await h.result).toMatchObject({
        status: "failed",
        error: { code: "authentication_cancelled" },
      });
      expect(flowEnds(h.events)).toBe(1);
    });
  });
});
