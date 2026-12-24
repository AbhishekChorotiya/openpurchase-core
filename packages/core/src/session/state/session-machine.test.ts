// Tests for the session machine's refresh handling: `refreshing` is the only state that takes a refreshed list.
import { describe, expect, it } from "vitest";

import type { PaymentMethodList } from "../../api/readers/payment-method-list.js";
import { SensitiveIntentPrefill } from "../../api/readers/intent-prefill.js";
import { ok } from "../../lib/result.js";
import type { ClockPort } from "../../ports/clock.js";
import { startSessionMachine } from "./session-machine.js";
import { PAYMENT_LIST_SUBJECT } from "./session-table.js";

const rethrow = (error: unknown): never => {
  throw error;
};

const clock: ClockPort = { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined };

// A clock whose timers fire on demand, for the expiry timer.
function firingClock() {
  let now = 0;
  const timers = new Map<number, () => void>();
  let nextId = 0;
  const port: ClockPort = {
    now: () => now,
    setTimeout: (callback) => {
      nextId += 1;
      timers.set(nextId, callback);
      return nextId;
    },
    clearTimeout: (handle) => {
      if (typeof handle === "number") timers.delete(handle);
    },
  };
  const advanceTo = (ms: number): void => {
    now = ms;
    for (const [id, fire] of [...timers]) {
      timers.delete(id);
      fire();
    }
  };
  return { port, advanceTo };
}

const listWith = (
  id: string,
  status: "requires_payment_method" | "succeeded",
): PaymentMethodList => ({
  payment: { id: "pay_1", status, amount: 1, kind: "payment" },
  paymentMethods: [],
  savedPaymentMethods: [{ id, type: "card", isDefault: false, requiresCvc: false }],
  savedFunding: new Map(),
  cardNetworksByType: {},
  prefill: new SensitiveIntentPrefill(),
  hasEmail: false,
  intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
});

async function ready(
  port: ClockPort = clock,
  first = listWith("first", "requires_payment_method"),
) {
  const actor = startSessionMachine(
    () => Promise.resolve(ok(first)),
    port,
    PAYMENT_LIST_SUBJECT,
    rethrow,
  );
  await actor.settled;
  return actor;
}

async function refreshing() {
  const actor = await ready();
  actor.send({ type: "refresh.start" });
  return actor;
}

describe("refresh.start and refresh.end", () => {
  it("moves ready to refreshing and back, keeping the list", async () => {
    const actor = await refreshing();
    expect(actor.current().state).toBe("refreshing");
    actor.send({ type: "refresh.end" });
    expect(actor.current().state).toBe("ready");
    expect(actor.current().list?.savedPaymentMethods[0]?.id).toBe("first");
    actor.stop();
  });

  it("does not start a flow while refreshing, or a refresh while a flow runs", async () => {
    const actor = await refreshing();
    actor.send({ type: "flow.start" });
    expect(actor.current().state).toBe("refreshing");
    actor.stop();

    const busy = await ready();
    busy.send({ type: "flow.start" });
    busy.send({ type: "refresh.start" });
    expect(busy.current().state).toBe("busy");
    busy.stop();
  });

  it("expires while refreshing when the expiry passes", async () => {
    const { port, advanceTo } = firingClock();
    const list = listWith("first", "requires_payment_method");
    const expiring = {
      ...list,
      payment: { ...list.payment, expiresAt: new Date(1000).toISOString() },
    };
    const actor = await ready(port, expiring);
    actor.send({ type: "refresh.start" });
    advanceTo(1000);
    expect(actor.current().state).toBe("expired");
    actor.stop();
  });

  it("expires when the backend says so during the refresh", async () => {
    const actor = await refreshing();
    actor.send({ type: "flow.expired" });
    expect(actor.current().state).toBe("expired");
    actor.stop();
  });
});

describe("list.refreshed", () => {
  it("replaces the list and returns to ready", async () => {
    const actor = await refreshing();
    actor.send({ type: "list.refreshed", list: listWith("second", "requires_payment_method") });
    expect(actor.current().state).toBe("ready");
    expect(actor.current().list?.savedPaymentMethods[0]?.id).toBe("second");
    actor.stop();
  });

  it("completes the session when the new list is terminal", async () => {
    const actor = await refreshing();
    actor.send({ type: "list.refreshed", list: listWith("second", "succeeded") });
    expect(actor.current().state).toBe("completed");
    actor.stop();
  });

  it("is ignored in ready, without a refresh in progress", async () => {
    const actor = await ready();
    actor.send({ type: "list.refreshed", list: listWith("second", "requires_payment_method") });
    expect(actor.current().list?.savedPaymentMethods[0]?.id).toBe("first");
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
    const completed = await refreshing();
    completed.send({ type: "list.refreshed", list: listWith("second", "succeeded") });
    completed.send({ type: "list.refreshed", list: listWith("third", "requires_payment_method") });
    expect(completed.current().state).toBe("completed");
    expect(completed.current().list?.savedPaymentMethods[0]?.id).toBe("second");
    completed.stop();

    const expired = await refreshing();
    expired.send({ type: "flow.expired" });
    expired.send({ type: "list.refreshed", list: listWith("third", "requires_payment_method") });
    expect(expired.current().state).toBe("expired");
    expect(expired.current().list?.savedPaymentMethods[0]?.id).toBe("first");
    expired.stop();
  });
});

describe("startRefusal", () => {
  // The refusal is read from the state alone, so it must agree with what the machine really takes.
  function takes(actor: Awaited<ReturnType<typeof ready>>): boolean {
    const before = actor.current().state;
    actor.send({ type: "flow.start" });
    return actor.current().state !== before;
  }

  it("is nothing in ready, and the state's own name in every other state, as the machine takes it", async () => {
    const actor = await ready();
    expect(actor.startRefusal()).toBeUndefined();
    actor.send({ type: "refresh.start" });
    expect(actor.startRefusal()).toBe("refreshing");
    expect(takes(actor)).toBe(false);
    actor.send({ type: "refresh.end" });
    expect(takes(actor)).toBe(true);
    expect(actor.startRefusal()).toBe("busy");
    actor.send({ type: "flow.expired" });
    expect(actor.startRefusal()).toBe("expired");
    expect(takes(actor)).toBe(false);
    actor.stop();
    expect(actor.startRefusal()).toBe("destroyed");
  });

  it("names a completed session", async () => {
    const actor = await ready(clock, listWith("first", "succeeded"));
    expect(actor.startRefusal()).toBe("completed");
    expect(takes(actor)).toBe(false);
    actor.stop();
  });
});

describe("listeners", () => {
  it("isolates a throwing subscriber: the others hear, the send is answered, onError hears it once", async () => {
    const errors: unknown[] = [];
    const actor = startSessionMachine(
      () => Promise.resolve(ok(listWith("first", "requires_payment_method"))),
      clock,
      PAYMENT_LIST_SUBJECT,
      (error) => {
        errors.push(error);
      },
    );
    await actor.settled;
    const heard: string[] = [];
    actor.subscribe(() => {
      throw new Error("boom");
    });
    actor.subscribe((snapshot) => {
      heard.push(snapshot.state);
    });
    actor.send({ type: "flow.start" });
    expect(actor.current().state).toBe("busy");
    expect(heard).toEqual(["busy"]);
    expect(errors).toHaveLength(1);
    actor.stop();
  });

  it("takes a start sent from inside a listener at once and tells the listeners in order", async () => {
    const actor = await ready();
    const heard: string[] = [];
    actor.subscribe((snapshot) => {
      if (snapshot.state === "refreshing") {
        actor.send({ type: "list.refreshed", list: listWith("second", "requires_payment_method") });
      }
    });
    actor.subscribe((snapshot) => {
      heard.push(snapshot.state);
    });
    actor.send({ type: "refresh.start" });
    expect(actor.current().state).toBe("ready");
    expect(heard).toEqual(["refreshing", "ready"]);
    actor.stop();
  });
});
