import { describe, expect, it } from "vitest";

import type { ListedMethod } from "../../domain/payment.js";
import { listedKind } from "../../api/methods/registry.js";
import type { SavedPaymentMethod } from "../../public/saved-payment-method.js";
import type { PaymentMethodSessionSnapshot } from "../../public/payment-method-session.js";
import { derivePaymentMethodSessionEvents, deriveSessionEvents } from "./session-events.js";
import type { SessionSnapshot } from "./snapshot.js";

const method = (type: string, category: string): ListedMethod => ({
  type,
  category,
  kind: listedKind(category, type),
  saveSupport: "no",
  experience: [],
});
const card = method("card", "card");
const savedCard = { last4: "4242", expiryMonth: 12, expiryYear: 2030, isExpired: false };
const saved: SavedPaymentMethod = {
  id: "s1",
  type: "card",
  card: savedCard,
  isDefault: false,
  requiresCvc: false,
};

function snapshot(patch: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    id: "pay_1",
    state: "ready",
    payment: { id: "pay_1", status: "requires_payment_method", amount: 100, kind: "payment" },
    paymentMethods: [card],
    savedPaymentMethods: [saved],
    ...patch,
  };
}

function withStatus(
  base: SessionSnapshot,
  status: SessionSnapshot["payment"]["status"],
): SessionSnapshot {
  return { ...base, payment: { ...base.payment, status } };
}

describe("deriveSessionEvents", () => {
  it("gives nothing for the same snapshot", () => {
    const a = snapshot();
    expect(deriveSessionEvents(a, a)).toEqual([]);
  });

  it("gives nothing for a refresh with equal content in new objects", () => {
    const a = snapshot();
    const b = snapshot({ paymentMethods: [{ ...card }], savedPaymentMethods: [{ ...saved }] });
    expect(deriveSessionEvents(a, b)).toEqual([]);
  });

  it("gives statuschange with status and previous", () => {
    const a = snapshot();
    expect(deriveSessionEvents(a, withStatus(a, "succeeded"))).toEqual([
      { type: "statuschange", status: "succeeded", previous: "requires_payment_method" },
    ]);
  });

  it("gives no statuschange for a state-only change", () => {
    const a = snapshot();
    expect(deriveSessionEvents(a, { ...a, state: "busy" })).toEqual([]);
  });

  it("gives expire once, on the transition", () => {
    const a = snapshot();
    const expired = { ...a, state: "expired" as const };
    expect(deriveSessionEvents(a, expired)).toEqual([{ type: "expire" }]);
    expect(deriveSessionEvents(expired, { ...expired })).toEqual([]);
  });

  it("gives expire without statuschange when it expires during a confirm", () => {
    const busy = snapshot({ state: "busy" });
    expect(deriveSessionEvents(busy, { ...busy, state: "expired" })).toEqual([{ type: "expire" }]);
  });

  it("gives paymentmethodschange for a list-only change", () => {
    const a = snapshot();
    expect(
      deriveSessionEvents(a, snapshot({ paymentMethods: [card, method("paypal", "wallet")] })),
    ).toEqual([{ type: "paymentmethodschange" }]);
  });

  it("gives paymentmethodschange when a saved method expires", () => {
    const a = snapshot();
    const expiredSaved: SavedPaymentMethod = {
      ...saved,
      card: { ...savedCard, isExpired: true },
    };
    expect(deriveSessionEvents(a, snapshot({ savedPaymentMethods: [expiredSaved] }))).toEqual([
      { type: "paymentmethodschange" },
    ]);
  });

  it("orders statuschange, expire, paymentmethodschange", () => {
    const a = snapshot();
    const b = withStatus(snapshot({ state: "expired", paymentMethods: [] }), "cancelled");
    expect(deriveSessionEvents(a, b).map((e) => e.type)).toEqual([
      "statuschange",
      "expire",
      "paymentmethodschange",
    ]);
  });
});

describe("derivePaymentMethodSessionEvents", () => {
  const at = (state: PaymentMethodSessionSnapshot["state"]): PaymentMethodSessionSnapshot => ({
    id: "pms_1",
    state,
  });

  it("derives expire once, when the session becomes expired", () => {
    expect(derivePaymentMethodSessionEvents(at("ready"), at("expired"))).toEqual([
      { type: "expire" },
    ]);
    expect(derivePaymentMethodSessionEvents(at("expired"), at("expired"))).toEqual([]);
    expect(derivePaymentMethodSessionEvents(at("busy"), at("expired"))).toEqual([
      { type: "expire" },
    ]);
  });

  it("derives nothing for the other changes", () => {
    for (const state of ["busy", "completed", "destroyed"] as const) {
      expect(derivePaymentMethodSessionEvents(at("ready"), at(state))).toEqual([]);
    }
  });
});
