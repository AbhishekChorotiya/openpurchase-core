// Tests for the registry of wallet sheets: binding to a link, the cap, order attempts, the hold and its promise, the exits.
import { describe, expect, it } from "vitest";

import { markSensitive } from "../../../lib/brand.js";
import type { ConfirmResult } from "../../../public/payment-session.js";
import { createWalletSheets, type IssuedSheet, type WalletSheets } from "./wallet-sheets.js";
import { fakeClock, flush } from "./wallets.fixtures.js";

// The sheet lock's cap.
const MAX_SHEET_HOLD_MS = 10 * 60_000;

type OrderAttempt = Exclude<ReturnType<WalletSheets["beginOrder"]>, string>;

const sheetOf = (id: string): IssuedSheet => ({
  id,
  wallet: "paypal",
  connector: "stripe",
  quote: { totalPrice: "65.40", currencyCode: "USD" },
  charge: { minor: 6540, amount: 6540, shipping: 0, tax: 0, exponent: 2 },
  confirmation: "auto",
  collect: {},
  isValidationFailed: false,
});

const RESULT: ConfirmResult = {
  status: "succeeded",
  payment: { id: "pay_1", status: "succeeded", amount: 1, kind: "payment" },
};

function setup() {
  const clock = fakeClock();
  const errors: unknown[] = [];
  const sheets = createWalletSheets({
    clock,
    onError: (error) => {
      errors.push(error);
    },
  });
  sheets.issue(sheetOf("a"), "link-1");
  sheets.issue(sheetOf("b"), "link-2");
  return { clock, sheets, errors };
}

const stateOf = (sheets: ReturnType<typeof setup>["sheets"], id: string, owner: string) =>
  sheets.find(id, owner)?.state.type;

function attemptOf(result: OrderAttempt | string): OrderAttempt {
  if (typeof result === "string") throw new Error(`expected an attempt, got ${result}`);
  return result;
}

describe("a sheet's link", () => {
  it("is found only by the link that built it", () => {
    const { sheets } = setup();
    expect(stateOf(sheets, "a", "link-1")).toBe("idle");
    expect(sheets.find("a", "link-2")).toBeUndefined();
    expect(sheets.find("nope", "link-1")).toBeUndefined();
  });

  it("is released without touching the other link's sheet or its pending order", () => {
    const { sheets } = setup();
    const mine = attemptOf(sheets.beginOrder("a", new AbortController().signal));
    const other = attemptOf(sheets.beginOrder("b", new AbortController().signal));
    sheets.release("link-1");
    expect(sheets.find("a", "link-1")).toBeUndefined();
    expect(mine.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(false);
    expect(stateOf(sheets, "b", "link-2")).toBe("ordering");
    expect(other.issue(markSensitive("ORDER"))).toBe(true);
  });

  it("does not release a sheet whose authorization runs; the flow ends it", () => {
    const { sheets } = setup();
    sheets.dispatch("a", { type: "authorize" });
    sheets.release("link-1");
    expect(stateOf(sheets, "a", "link-1")).toBe("authorized");
  });

  it("forgets the idle sheets of a refresh, and keeps one that is in use", () => {
    const { sheets } = setup();
    sheets.dispatch("b", { type: "click" });
    sheets.invalidate();
    expect(sheets.find("a", "link-1")).toBeUndefined();
    expect(stateOf(sheets, "b", "link-2")).toBe("open");
  });
});

describe("occupancy", () => {
  it("is one answer for every sheet, and does not count the sheet that asks", () => {
    const { sheets } = setup();
    expect(sheets.isOccupied()).toBe(false);
    sheets.dispatch("a", { type: "click" });
    expect(sheets.isOccupied()).toBe(true);
    expect(sheets.isOccupied("a")).toBe(false);
    expect(sheets.isOccupied("b")).toBe(true);
    sheets.dispatch("a", { type: "cancel" });
    expect(sheets.isOccupied()).toBe(false);
  });

  it("tells subscribers about every change, and a throwing subscriber stops nobody", () => {
    const { sheets, errors } = setup();
    let told = 0;
    sheets.subscribe(() => {
      throw new Error("boom");
    });
    sheets.subscribe(() => {
      told += 1;
    });
    sheets.dispatch("a", { type: "click" });
    expect(told).toBe(1);
    expect(errors).toHaveLength(1);
  });
});

describe("the cap", () => {
  it("is armed once at the click and carried through the orders", () => {
    const { clock, sheets } = setup();
    sheets.dispatch("a", { type: "click" });
    clock.advance(MAX_SHEET_HOLD_MS - 2_000);
    const attempt = attemptOf(sheets.beginOrder("a", new AbortController().signal));
    clock.advance(1_000);
    expect(attempt.issue(markSensitive("ORDER"))).toBe(true);
    // A second click on the open sheet keeps the cap too.
    sheets.dispatch("a", { type: "click" });
    clock.advance(999);
    expect(stateOf(sheets, "a", "link-1")).toBe("open");
    clock.advance(1);
    expect(stateOf(sheets, "a", "link-1")).toBe("idle");
  });

  it("is not re-armed by Google's invalid-data retry: the same click keeps its remaining time", () => {
    const { clock, sheets } = setup();
    sheets.dispatch("a", { type: "click" });
    clock.advance(MAX_SHEET_HOLD_MS - 5_000);
    sheets.dispatch("a", { type: "authorize" });
    clock.advance(2_000);
    sheets.finish("a", true);
    expect(stateOf(sheets, "a", "link-1")).toBe("open");
    clock.advance(2_999);
    expect(stateOf(sheets, "a", "link-1")).toBe("open");
    clock.advance(1);
    expect(stateOf(sheets, "a", "link-1")).toBe("idle");
  });

  it("closes the sheet at the end of a flow that ran past the cap, instead of opening it for a retry", () => {
    const { clock, sheets } = setup();
    sheets.dispatch("a", { type: "click" });
    sheets.dispatch("a", { type: "authorize" });
    clock.advance(MAX_SHEET_HOLD_MS);
    expect(stateOf(sheets, "a", "link-1")).toBe("authorized");
    sheets.finish("a", true);
    expect(stateOf(sheets, "a", "link-1")).toBe("idle");
    clock.advance(MAX_SHEET_HOLD_MS);
    expect(stateOf(sheets, "a", "link-1")).toBe("idle");
  });

  it("aborts a pending order when it ends the sheet's wait, and ignores the late answer", () => {
    const { clock, sheets } = setup();
    const attempt = attemptOf(sheets.beginOrder("a", new AbortController().signal));
    clock.advance(MAX_SHEET_HOLD_MS);
    expect(attempt.signal.aborted).toBe(true);
    expect(attempt.issue(markSensitive("LATE"))).toBe(false);
    expect(stateOf(sheets, "a", "link-1")).toBe("idle");
  });

  it("is not restarted by a cancel that never comes: a new click starts a new cap", () => {
    const { clock, sheets } = setup();
    sheets.dispatch("a", { type: "click" });
    clock.advance(MAX_SHEET_HOLD_MS);
    sheets.dispatch("a", { type: "click" });
    clock.advance(MAX_SHEET_HOLD_MS - 1);
    expect(stateOf(sheets, "a", "link-1")).toBe("open");
  });
});

describe("order attempts", () => {
  it("allows one at a time, aborts one at a cancel, and does not let a stale one end the next", () => {
    const { sheets } = setup();
    const first = attemptOf(sheets.beginOrder("a", new AbortController().signal));
    expect(sheets.beginOrder("a", new AbortController().signal)).toBe("ordering");
    sheets.dispatch("a", { type: "cancel" });
    expect(first.signal.aborted).toBe(true);
    const next = attemptOf(sheets.beginOrder("a", new AbortController().signal));
    expect(first.fail()).toBe(false);
    expect(first.issue(markSensitive("OLD"))).toBe(false);
    expect(stateOf(sheets, "a", "link-1")).toBe("ordering");
    expect(next.fail()).toBe(true);
    expect(stateOf(sheets, "a", "link-1")).toBe("idle");
  });

  it("aborts with the page's link, also one that is already closed", () => {
    const { sheets } = setup();
    const link = new AbortController();
    const attempt = attemptOf(sheets.beginOrder("a", link.signal));
    link.abort();
    expect(attempt.signal.aborted).toBe(true);
    expect(attempt.issue(markSensitive("ORDER"))).toBe(false);
    sheets.dispatch("a", { type: "cancel" });
    const closed = new AbortController();
    closed.abort();
    expect(attemptOf(sheets.beginOrder("a", closed.signal)).signal.aborted).toBe(true);
  });

  it("is unknown for a sheet that is gone", () => {
    const { sheets } = setup();
    expect(sheets.beginOrder("nope", new AbortController().signal)).toBe("unknown");
  });
});

describe("the hold", () => {
  function held(isSheetOpen = false) {
    const harness = setup();
    harness.sheets.dispatch("a", { type: "authorize" });
    const holdId = harness.sheets.hold("a", 1_000, isSheetOpen);
    if (holdId === undefined) throw new Error("expected a hold");
    return { ...harness, holdId, leaving: harness.sheets.leaveHold("a") };
  }

  it("ends in the resume, which carries its input, and answers the merchant with the flow's result", async () => {
    const { sheets, holdId, leaving } = held();
    const resumed = sheets.resume(holdId, { returnUrl: "https://shop.test/r" });
    expect(await leaving).toMatchObject({
      state: { type: "confirming" },
      event: { type: "resume", input: { returnUrl: "https://shop.test/r" } },
    });
    expect(sheets.resume(holdId, {})).toBeUndefined();
    sheets.finish("a", false, RESULT);
    expect(await resumed).toBe(RESULT);
    expect(stateOf(sheets, "a", "link-1")).toBe("idle");
  });

  it("ends at its time on the clock, and a late resume has nothing to resume", async () => {
    const { clock, sheets, holdId, leaving } = held();
    clock.advance(999);
    expect(stateOf(sheets, "a", "link-1")).toBe("held");
    clock.advance(1);
    expect(await leaving).toMatchObject({ event: { type: "hold.due" } });
    expect(sheets.resume(holdId, {})).toBeUndefined();
  });

  it("ends the moment the link closes, and at once when the session is destroyed", async () => {
    const closing = held();
    closing.sheets.release("link-1");
    expect(await closing.leaving).toMatchObject({ state: { type: "closed", reason: "released" } });
    const destroyed = held();
    destroyed.sheets.dispose();
    // Nothing waited for the flow: the hold is gone in the same turn.
    expect(destroyed.sheets.find("a", "link-1")).toBeUndefined();
    expect(destroyed.sheets.isOccupied()).toBe(false);
    expect(await destroyed.leaving).toMatchObject({
      state: { type: "closed", reason: "destroyed" },
    });
    expect(destroyed.sheets.resume(destroyed.holdId, {})).toBeUndefined();
  });

  it("leaves a merchant resume to its flow when the session is destroyed after the resume: the confirm may be sent", async () => {
    const { sheets, holdId } = held();
    const resumed = sheets.resume(holdId, {});
    sheets.dispose();
    await flush();
    sheets.finish("a", false, RESULT);
    expect(await resumed).toBe(RESULT);
  });

  it("ends at the cancel of a sheet still on screen, and not at the cancel of a closed one", async () => {
    const closed = held(false);
    closed.sheets.dispatch("a", { type: "cancel" });
    expect(stateOf(closed.sheets, "a", "link-1")).toBe("held");
    const open = held(true);
    open.sheets.dispatch("a", { type: "cancel" });
    expect(await open.leaving).toMatchObject({
      state: { type: "idle" },
      event: { type: "cancel" },
    });
  });

  it("is refused for a sheet that is not authorized or that is gone", () => {
    const { sheets } = setup();
    expect(sheets.hold("a", 1_000, false)).toBeUndefined();
    expect(sheets.hold("nope", 1_000, false)).toBeUndefined();
  });

  it("answers a waiter at once when the sheet is gone", async () => {
    const { sheets } = setup();
    sheets.dispose();
    expect(await sheets.leaveHold("a")).toMatchObject({ state: { type: "closed" } });
    await flush();
  });
});

describe("the registry of a dead link", () => {
  it("frees the sheet of a released link when its flow ends, whatever the flow asked for", () => {
    const { sheets } = setup();
    sheets.dispatch("a", { type: "authorize" });
    sheets.release("link-1");
    sheets.finish("a", true);
    expect(sheets.find("a", "link-1")).toBeUndefined();
    expect(sheets.isOccupied()).toBe(false);
    // The other link's sheet is untouched.
    expect(stateOf(sheets, "b", "link-2")).toBe("idle");
  });

  it("refuses to issue a sheet for a released link, and for an ended session", () => {
    const { sheets } = setup();
    sheets.release("link-1");
    expect(sheets.issue(sheetOf("c"), "link-1")).toBe(false);
    expect(sheets.find("c", "link-1")).toBeUndefined();
    expect(sheets.issue(sheetOf("d"), "link-2")).toBe(true);
    sheets.dispose();
    expect(sheets.issue(sheetOf("e"), "link-3")).toBe(false);
    expect(sheets.find("e", "link-3")).toBeUndefined();
  });
});

describe("the exits", () => {
  it("frees the sheet at finish, or keeps it open for another try", () => {
    const { sheets } = setup();
    sheets.dispatch("a", { type: "authorize" });
    sheets.finish("a", true);
    expect(stateOf(sheets, "a", "link-1")).toBe("open");
    sheets.dispatch("a", { type: "authorize" });
    sheets.finish("a", false);
    expect(stateOf(sheets, "a", "link-1")).toBe("idle");
  });

  it("tolerates a finish after the sheet was destroyed", () => {
    const { sheets } = setup();
    sheets.dispatch("a", { type: "authorize" });
    sheets.dispose();
    expect(() => {
      sheets.finish("a", false, RESULT);
    }).not.toThrow();
  });

  it("stops every timer of a sheet that closed", () => {
    const { clock, sheets } = setup();
    sheets.dispatch("a", { type: "click" });
    sheets.release("link-1");
    expect(() => {
      clock.advance(MAX_SHEET_HOLD_MS);
    }).not.toThrow();
  });
});

describe("what a change reaches", () => {
  it("answers no current click for a sheet that is gone, or for an earlier click", () => {
    const { sheets } = setup();
    sheets.dispatch("a", { type: "click" });
    expect(sheets.isCurrentClick("a", 1)).toBe(true);
    expect(sheets.isCurrentClick("a", 0)).toBe(false);
    expect(sheets.isCurrentClick("nope", 1)).toBe(false);
  });

  it("tells a subscriber nothing once it unsubscribed, and one added during a change from the next on", () => {
    const { sheets } = setup();
    const heard: string[] = [];
    const stop = sheets.subscribe(() => {
      heard.push("first");
      stop();
      sheets.subscribe(() => heard.push("late"));
    });
    sheets.dispatch("a", { type: "click" });
    expect(heard).toEqual(["first"]);
    sheets.dispatch("a", { type: "cancel" });
    expect(heard).toEqual(["first", "late"]);
  });
});

describe("an order attempt and its link", () => {
  it("aborts with the link's own reason", () => {
    const { sheets } = setup();
    const link = new AbortController();
    const attempt = attemptOf(sheets.beginOrder("a", link.signal));
    const reason = new Error("page gone");
    link.abort(reason);
    expect(attempt.signal.reason).toBe(reason);
  });
});

describe("one hold among several", () => {
  it("never gives two holds one id, so an earlier id cannot resume a later hold", () => {
    const { sheets } = setup();
    sheets.dispatch("a", { type: "authorize" });
    const first = sheets.hold("a", 1_000, true);
    sheets.dispatch("a", { type: "cancel" });
    sheets.dispatch("a", { type: "authorize" });
    const second = sheets.hold("a", 1_000, true);
    expect(second).not.toBe(first);
    expect(sheets.resume(first ?? "", {})).toBeUndefined();
    expect(stateOf(sheets, "a", "link-1")).toBe("held");
  });

  it("answers only the finished sheet's merchant, with that flow's result", async () => {
    const { sheets } = setup();
    for (const id of ["a", "b"]) sheets.dispatch(id, { type: "authorize" });
    const resumedA = sheets.resume(sheets.hold("a", 1_000, false) ?? "", {});
    const resumedB = sheets.resume(sheets.hold("b", 1_000, false) ?? "", {});
    const answered: string[] = [];
    void resumedB?.then(() => answered.push("b"));
    sheets.finish("a", false, RESULT);
    expect(await resumedA).toBe(RESULT);
    await flush();
    expect(answered).toEqual([]);
    sheets.finish("b", false);
    expect(await resumedB).toBeUndefined();
  });

  it("says a sheet that is gone was destroyed to whoever waits for its hold", async () => {
    const { sheets } = setup();
    expect(await sheets.leaveHold("nope")).toEqual({
      state: { type: "closed", reason: "destroyed" },
      event: undefined,
    });
  });
});
