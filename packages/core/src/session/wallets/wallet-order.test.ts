// Tests for the order slot: one order at a time, a cap per sheet, and no late answer or spent id surviving.
import { describe, expect, it } from "vitest";

import { createWalletOrder, MAX_ORDERS_PER_SHEET, type OrderAttempt } from "./wallet-order.js";

const begin = (order: ReturnType<typeof createWalletOrder>, link = new AbortController()) => {
  const attempt = order.begin(link.signal);
  if (typeof attempt === "string") throw new Error(`expected an attempt, got ${attempt}`);
  return attempt;
};

const issued = (order: ReturnType<typeof createWalletOrder>, id = "ORDER_1"): OrderAttempt => {
  const attempt = begin(order);
  expect(attempt.issue(id)).toBe(true);
  return attempt;
};

describe("createWalletOrder", () => {
  it("has no id until the backend's answer is issued", () => {
    const order = createWalletOrder();
    expect(order.id()).toBeUndefined();
    const attempt = begin(order);
    expect(order.id()).toBeUndefined();
    attempt.issue("ORDER_1");
    expect(order.id()).toBe("ORDER_1");
  });

  it("refuses a second order while one is pending", () => {
    const order = createWalletOrder();
    begin(order);
    expect(order.begin(new AbortController().signal)).toBe("busy");
  });

  it("allows a new order over an issued one that was not approved, and uses the newest id", () => {
    const order = createWalletOrder();
    issued(order, "ORDER_1");
    issued(order, "ORDER_2");
    expect(order.id()).toBe("ORDER_2");
  });

  it("refuses a second order while the first is approved and not yet confirmed, until it is released", () => {
    const order = createWalletOrder();
    issued(order);
    expect(order.claim()).toBe(true);
    expect(order.begin(new AbortController().signal)).toBe("busy");
    order.release();
    expect(order.id()).toBeUndefined();
    expect(typeof order.begin(new AbortController().signal)).toBe("object");
  });

  it("lets only the first authorization claim an issued order", () => {
    const order = createWalletOrder();
    expect(order.claim()).toBe(false);
    issued(order);
    expect(order.claim()).toBe(true);
    expect(order.claim()).toBe(false);
  });

  it("does not release an order nobody claimed", () => {
    const order = createWalletOrder();
    issued(order);
    order.release();
    expect(order.id()).toBe("ORDER_1");
  });

  it(`stops at ${MAX_ORDERS_PER_SHEET} orders in all, failed ones included`, () => {
    const order = createWalletOrder();
    for (let count = 0; count < MAX_ORDERS_PER_SHEET; count += 1) begin(order).fail();
    expect(order.begin(new AbortController().signal)).toBe("limit");
  });

  it("aborts a pending order on cancel and ignores its late answer", () => {
    const order = createWalletOrder();
    const attempt = begin(order);
    order.cancel();
    expect(attempt.signal.aborted).toBe(true);
    expect(attempt.issue("LATE")).toBe(false);
    expect(order.id()).toBeUndefined();
  });

  it("does not let a late answer of a cancelled order replace a newer one", () => {
    const order = createWalletOrder();
    const old = begin(order);
    order.cancel();
    issued(order, "ORDER_2");
    expect(old.issue("LATE")).toBe(false);
    expect(order.id()).toBe("ORDER_2");
  });

  it("aborts a pending order when the page's link closes", () => {
    const order = createWalletOrder();
    const link = new AbortController();
    const attempt = begin(order, link);
    link.abort();
    expect(attempt.signal.aborted).toBe(true);
    expect(attempt.issue("LATE")).toBe(false);
  });

  it("starts aborted on a link that is already closed", () => {
    const order = createWalletOrder();
    const link = new AbortController();
    link.abort();
    expect(begin(order, link).signal.aborted).toBe(true);
  });

  it("forgets an issued order on cancel, but keeps an approved one", () => {
    const order = createWalletOrder();
    issued(order);
    order.cancel();
    expect(order.id()).toBeUndefined();
    issued(order, "ORDER_2");
    order.claim();
    order.cancel();
    expect(order.id()).toBe("ORDER_2");
  });

  it("frees a failed attempt for the next one", () => {
    const order = createWalletOrder();
    begin(order).fail();
    expect(typeof order.begin(new AbortController().signal)).toBe("object");
  });

  it("tells whether a failed attempt was still the current one", () => {
    const order = createWalletOrder();
    const stale = begin(order);
    order.cancel();
    const mine = begin(order);
    expect(stale.fail()).toBe(false);
    expect(mine.fail()).toBe(true);
  });
});
