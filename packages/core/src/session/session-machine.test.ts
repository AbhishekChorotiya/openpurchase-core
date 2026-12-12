// Tests for the session machine's list.refreshed handling: only `ready` takes a refreshed list.
import { describe, expect, it } from "vitest";

import type { PaymentMethodList } from "../api/index.js";
import { ok } from "../lib/index.js";
import type { ClockPort } from "../ports/index.js";
import { startSessionMachine } from "./session-machine.js";

const clock: ClockPort = { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined };

const listWith = (
  id: string,
  status: "requires_payment_method" | "succeeded",
): PaymentMethodList => ({
  payment: { id: "pay_1", status, amount: 1, kind: "payment" },
  paymentMethods: [],
  savedPaymentMethods: [{ id, type: "card", isDefault: false, requiresCvc: false }],
  savedWireTypes: new Map(),
  intent: { paymentType: undefined, hasMandatePayment: false, isGuest: false },
});

async function ready() {
  const actor = startSessionMachine(
    () => Promise.resolve(ok(listWith("first", "requires_payment_method"))),
    clock,
  );
  await actor.settled;
  return actor;
}

describe("list.refreshed", () => {
  it("replaces the list in ready and stays ready", async () => {
    const actor = await ready();
    actor.send({ type: "list.refreshed", list: listWith("second", "requires_payment_method") });
    expect(actor.current().state).toBe("ready");
    expect(actor.current().list?.savedPaymentMethods[0]?.id).toBe("second");
    actor.stop();
  });

  it("completes the session when the new list is terminal", async () => {
    const actor = await ready();
    actor.send({ type: "list.refreshed", list: listWith("second", "succeeded") });
    expect(actor.current().state).toBe("completed");
    actor.stop();
  });

  it("is ignored while busy, so a running flow keeps its list", async () => {
    const actor = await ready();
    actor.send({ type: "flow.start" });
    actor.send({ type: "list.refreshed", list: listWith("second", "requires_payment_method") });
    expect(actor.current().state).toBe("busy");
    expect(actor.current().list?.savedPaymentMethods[0]?.id).toBe("first");
    actor.stop();
  });

  it("is ignored once the session is completed or expired", async () => {
    const completed = await ready();
    completed.send({ type: "list.refreshed", list: listWith("second", "succeeded") });
    completed.send({ type: "list.refreshed", list: listWith("third", "requires_payment_method") });
    expect(completed.current().state).toBe("completed");
    expect(completed.current().list?.savedPaymentMethods[0]?.id).toBe("second");
    completed.stop();

    const expired = await ready();
    expired.send({ type: "flow.expired" });
    expired.send({ type: "list.refreshed", list: listWith("third", "requires_payment_method") });
    expect(expired.current().state).toBe("expired");
    expect(expired.current().list?.savedPaymentMethods[0]?.id).toBe("first");
    expired.stop();
  });
});
