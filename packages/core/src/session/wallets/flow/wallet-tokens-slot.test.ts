// Tests for the lazy wallet slot: nothing until a consumer asks, one E3 call per wallet, latest start wins.
import { describe, expect, it } from "vitest";

import { type ApiFailure, toOpError } from "../../../api/failures/map-api-failure.js";
import type { PaymentUpdate } from "../../../api/readers/payment.js";
import type { SessionTokens } from "../../../api/readers/session-tokens/read-session-tokens.js";
import { err, ok, type Result } from "../../../lib/result.js";
import type { Logger } from "../../../telemetry/logger.js";
import { createWalletTokensSlot } from "./wallet-tokens-slot.js";
import { flush } from "./wallets.fixtures.js";
import { paymentUpdate, tokensOf } from "../sheet/wallet-entries.fixtures.js";

interface Pending<T> {
  resolve(value: Result<T, ApiFailure>): void;
}

function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no request at ${index}`);
  return item;
}

function setup() {
  const e3: {
    wallets: readonly string[];
    signal: AbortSignal | undefined;
    answer: Pending<SessionTokens>;
  }[] = [];
  const e5: Pending<PaymentUpdate>[] = [];
  const records: { name: string; attributes: unknown }[] = [];
  const logger: Logger = {
    log: (name, attributes) => {
      records.push({ name, attributes });
    },
    flush: () => undefined,
    destroy: () => undefined,
  };
  const slot = createWalletTokensSlot({
    gateway: {
      loadSessionTokens: ({ wallets }, options) =>
        new Promise((resolve) => {
          e3.push({ wallets, signal: options?.signal, answer: { resolve } });
        }),
      retrievePayment: () =>
        new Promise((resolve) => {
          e5.push({ resolve });
        }),
    },
    logger,
  });
  return { slot, e3, e5, records };
}

const answerBoth = async (
  e3: Pending<SessionTokens>,
  e5: Pending<PaymentUpdate>,
): Promise<void> => {
  e3.resolve(ok(tokensOf()));
  e5.resolve(ok(paymentUpdate()));
  await flush();
};

describe("createWalletTokensSlot", () => {
  it("makes no request until the first consumer prepares it, and none for an empty list", () => {
    const { slot, e3, e5 } = setup();
    expect(slot.state()).toEqual({ status: "idle" });
    slot.prepare([]);
    slot.restart();
    expect(slot.state()).toEqual({ status: "idle" });
    expect(e3).toHaveLength(0);
    expect(e5).toHaveLength(0);
  });

  it("asks E3 for exactly the wallets named, once, and E5 beside it", async () => {
    const { slot, e3, e5, records } = setup();
    slot.prepare(["google_pay"]);
    slot.prepare(["google_pay"]);
    expect(e3.map((call) => call.wallets)).toEqual([["google_pay"]]);
    expect(e5).toHaveLength(1);
    expect(slot.state()).toEqual({ status: "pending" });
    await answerBoth(nth(e3, 0).answer, nth(e5, 0));
    expect(slot.state()).toMatchObject({ status: "ready" });
    expect(records).toEqual([
      { name: "wallet.session_tokens.requested", attributes: { wallet_count: 1, call_count: 1 } },
    ]);
  });

  it("notifies subscribers when the state changes, until they unsubscribe", async () => {
    const { slot, e3, e5 } = setup();
    let calls = 0;
    const unsubscribe = slot.subscribe(() => {
      calls += 1;
    });
    slot.prepare(["google_pay"]);
    expect(calls).toBe(1);
    await answerBoth(nth(e3, 0).answer, nth(e5, 0));
    expect(calls).toBe(2);
    unsubscribe();
    slot.restart();
    expect(calls).toBe(2);
  });

  it("restarts only after it was started, and drops the answer of the start it replaced", async () => {
    const { slot, e3, e5, records } = setup();
    slot.prepare(["google_pay"]);
    slot.restart();
    expect(e3).toHaveLength(2);
    expect(e3[0]?.signal?.aborted).toBe(true);
    await answerBoth(nth(e3, 0).answer, nth(e5, 0));
    expect(slot.state()).toEqual({ status: "pending" });
    await answerBoth(nth(e3, 1).answer, nth(e5, 1));
    expect(slot.state()).toMatchObject({ status: "ready" });
    expect(records.map((record) => record.attributes)).toEqual([
      { wallet_count: 1, call_count: 1 },
      { wallet_count: 1, call_count: 2 },
    ]);
  });

  it("becomes unavailable when E5 fails, and never throws", async () => {
    const { slot, e3, e5 } = setup();
    slot.prepare(["google_pay"]);
    e3[0]?.answer.resolve(ok(tokensOf()));
    e5[0]?.resolve(err({ kind: "error", error: toOpError("internal_error", (code) => code) }));
    await flush();
    expect(slot.state()).toEqual({ status: "unavailable", reason: "request_failed" });
  });

  it("asks one E3 call per wallet on the first call, and a failing one fails only its wallet", async () => {
    const { slot, e3, e5 } = setup();
    slot.prepare(["apple_pay", "google_pay"]);
    expect(e3.map((call) => call.wallets)).toEqual([["apple_pay"], ["google_pay"]]);
    expect(e5).toHaveLength(1);
    nth(e3, 0).answer.resolve(
      err({ kind: "error", error: toOpError("internal_error", (code) => code) }),
    );
    nth(e3, 1).answer.resolve(ok(tokensOf()));
    nth(e5, 0).resolve(ok(paymentUpdate()));
    await flush();
    expect(slot.state()).toMatchObject({ status: "ready", waiting: [], failed: ["apple_pay"] });
  });

  it("keeps a wallet waiting until its own call answers", async () => {
    const { slot, e3, e5 } = setup();
    slot.prepare(["apple_pay", "google_pay"]);
    nth(e5, 0).resolve(ok(paymentUpdate()));
    nth(e3, 1).answer.resolve(ok(tokensOf()));
    await flush();
    expect(slot.state()).toMatchObject({ status: "ready", waiting: ["apple_pay"], failed: [] });
  });

  it("requests only the added wallets later, and keeps what the first call gave", async () => {
    const { slot, e3, e5, records } = setup();
    slot.prepare(["google_pay"]);
    await answerBoth(nth(e3, 0).answer, nth(e5, 0));
    slot.prepare(["google_pay", "apple_pay"]);
    expect(e3.map((call) => call.wallets)).toEqual([["google_pay"], ["apple_pay"]]);
    expect(e5).toHaveLength(1);
    expect(slot.state()).toMatchObject({ status: "ready", waiting: ["apple_pay"], failed: [] });
    nth(e3, 1).answer.resolve(ok(tokensOf()));
    await flush();
    expect(slot.state()).toMatchObject({ status: "ready", waiting: [], failed: [] });
    slot.prepare(["apple_pay", "google_pay"]);
    expect(e3).toHaveLength(2);
    expect(records.map((record) => record.attributes)).toEqual([
      { wallet_count: 1, call_count: 1 },
      { wallet_count: 1, call_count: 2 },
    ]);
  });

  it("asks for wallets added while the first call is out at once, and waits for E5 to be ready", async () => {
    const { slot, e3, e5 } = setup();
    slot.prepare(["google_pay"]);
    slot.prepare(["apple_pay"]);
    expect(e3.map((call) => call.wallets)).toEqual([["google_pay"], ["apple_pay"]]);
    expect(slot.state()).toEqual({ status: "pending" });
    nth(e3, 0).answer.resolve(ok(tokensOf()));
    nth(e5, 0).resolve(ok(paymentUpdate()));
    await flush();
    expect(slot.state()).toMatchObject({ status: "ready", waiting: ["apple_pay"] });
  });

  it("makes only the added wallet failed when its own call fails", async () => {
    const { slot, e3, e5 } = setup();
    slot.prepare(["google_pay"]);
    await answerBoth(nth(e3, 0).answer, nth(e5, 0));
    slot.prepare(["apple_pay"]);
    nth(e3, 1).answer.resolve(
      err({ kind: "error", error: toOpError("internal_error", (code) => code) }),
    );
    await flush();
    expect(slot.state()).toMatchObject({ status: "ready", waiting: [], failed: ["apple_pay"] });
  });

  it("restarts with one call per wallet asked for so far, and one failure fails only its wallet", async () => {
    const { slot, e3, e5 } = setup();
    slot.prepare(["google_pay"]);
    await answerBoth(nth(e3, 0).answer, nth(e5, 0));
    slot.prepare(["apple_pay"]);
    slot.restart();
    expect(e3.map((call) => call.wallets)).toEqual([
      ["google_pay"],
      ["apple_pay"],
      ["google_pay"],
      ["apple_pay"],
    ]);
    expect(nth(e3, 1).signal?.aborted).toBe(true);
    nth(e3, 1).answer.resolve(ok(tokensOf()));
    await flush();
    expect(slot.state()).toEqual({ status: "pending" });
    nth(e3, 2).answer.resolve(ok(tokensOf()));
    nth(e3, 3).answer.resolve(
      err({ kind: "error", error: toOpError("internal_error", (code) => code) }),
    );
    nth(e5, 1).resolve(ok(paymentUpdate()));
    await flush();
    expect(slot.state()).toMatchObject({ status: "ready", waiting: [], failed: ["apple_pay"] });
  });

  it("ignores everything after dispose", async () => {
    const { slot, e3, e5 } = setup();
    slot.prepare(["google_pay"]);
    slot.dispose();
    await answerBoth(nth(e3, 0).answer, nth(e5, 0));
    expect(slot.state()).toEqual({ status: "unavailable", reason: "disposed" });
    slot.prepare(["google_pay"]);
    expect(e3).toHaveLength(1);
  });
});
