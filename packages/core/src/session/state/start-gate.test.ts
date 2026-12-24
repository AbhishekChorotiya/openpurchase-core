// Tests for the start gate: every kind against every session state, with and without a sheet in the way; the one call that
// checks and starts; and the busy store the wallet buttons follow.
import { describe, expect, it } from "vitest";

import { typedKeys } from "../../lib/narrow.js";
import type { ApiFailure } from "../../api/failures/map-api-failure.js";
import { SensitiveIntentPrefill } from "../../api/readers/intent-prefill.js";
import type { PaymentMethodList } from "../../api/readers/payment-method-list.js";
import { ok, type Result } from "../../lib/result.js";
import type { ClockPort } from "../../ports/clock.js";
import { startSessionMachine } from "./session-machine.js";
import { PAYMENT_LIST_SUBJECT, type SessionMachineState } from "./session-table.js";
import { createStartGate, type StartKind, type StartRefusal } from "./start-gate.js";

const KINDS = {
  confirm: true,
  refresh: true,
  click: true,
  order: true,
  authorize: true,
  validate: true,
  "wallet-confirm": true,
} satisfies Record<StartKind, true>;

// What every kind answers in a session state that is not `ready`: the state's own word; a session that never started or failed to load is destroyed.
const NOT_READY = {
  loading: "destroyed",
  failed: "destroyed",
  refreshing: "refreshing",
  busy: "busy",
  completed: "completed",
  expired: "expired",
  destroyed: "destroyed",
} satisfies Record<Exclude<SessionMachineState, "ready">, StartRefusal>;

// A real session machine, driven to the state the test names; only the sheets are a stand-in the test controls.
const clock: ClockPort = { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined };

const listWith = (status: "requires_payment_method" | "succeeded"): PaymentMethodList => ({
  payment: { id: "pay_1", status, amount: 1, kind: "payment" },
  paymentMethods: [],
  savedPaymentMethods: [],
  savedFunding: new Map(),
  cardNetworksByType: {},
  prefill: new SensitiveIntentPrefill(),
  hasEmail: false,
  intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
});

async function setup(initial: SessionMachineState = "ready") {
  const errors: unknown[] = [];
  const handleError = (error: unknown): void => {
    errors.push(error);
  };
  const load = (): Promise<Result<PaymentMethodList, ApiFailure>> => {
    if (initial === "loading") return new Promise(() => undefined);
    if (initial === "failed") return Promise.reject(new Error("load bug"));
    return Promise.resolve(
      ok(listWith(initial === "completed" ? "succeeded" : "requires_payment_method")),
    );
  };
  const session = startSessionMachine(load, clock, PAYMENT_LIST_SUBJECT, handleError);
  if (initial !== "loading") await session.settled;
  if (initial === "refreshing") session.send({ type: "refresh.start" });
  if (initial === "busy") session.send({ type: "flow.start" });
  if (initial === "expired") {
    session.send({ type: "flow.start" });
    session.send({ type: "flow.expired" });
  }
  if (initial === "destroyed") session.stop();
  let isOccupied = false;
  let exceptId: string | undefined;
  const sheetListeners = new Set<() => void>();
  const gate = createStartGate({
    session,
    sheets: {
      isOccupied: (id) => {
        exceptId = id;
        return isOccupied;
      },
      subscribe: (listener) => {
        sheetListeners.add(listener);
        return () => sheetListeners.delete(listener);
      },
    },
    onError: handleError,
  });
  return {
    gate,
    session,
    errors,
    exceptId: () => exceptId,
    setOccupied(isNextOccupied: boolean) {
      isOccupied = isNextOccupied;
      for (const tell of sheetListeners) tell();
    },
  };
}

describe("check", () => {
  it.each(
    typedKeys(NOT_READY).flatMap((phase) => typedKeys(KINDS).map((kind) => [phase, kind] as const)),
  )("answers the session's own word for every kind: %s + %s", async (phase, kind) => {
    for (const isOccupied of [false, true]) {
      const harness = await setup(phase);
      harness.setOccupied(isOccupied);
      expect(harness.gate.check(kind)).toBe(NOT_READY[phase]);
      harness.session.stop();
    }
  });

  it.each(typedKeys(KINDS))(
    "in a ready session, %s meets only a sheet in the way",
    async (kind) => {
      const harness = await setup();
      expect(harness.gate.check(kind)).toBeUndefined();
      harness.setOccupied(true);
      // The sheet's own confirm runs inside its occupied sheet.
      expect(harness.gate.check(kind)).toBe(kind === "wallet-confirm" ? undefined : "sheet");
      harness.session.stop();
    },
  );

  it("does not count the sheet that asks, and starts nothing", async () => {
    const harness = await setup();
    harness.setOccupied(true);
    harness.gate.check("click", "sheet-7");
    expect(harness.exceptId()).toBe("sheet-7");
    expect(harness.session.current().state).toBe("ready");
    harness.session.stop();
  });
});

describe("begin", () => {
  it("moves the session to busy for a confirm and to refreshing for a refresh, only when nothing refuses", async () => {
    const stateAfter = async (kind: "confirm" | "wallet-confirm" | "refresh") => {
      const harness = await setup();
      expect(harness.gate.begin(kind)).toBeUndefined();
      const { state } = harness.session.current();
      harness.session.stop();
      return state;
    };
    expect(await stateAfter("confirm")).toBe("busy");
    expect(await stateAfter("wallet-confirm")).toBe("busy");
    expect(await stateAfter("refresh")).toBe("refreshing");
  });

  it("accepts one start, also when a second is made at once or from inside a session listener", async () => {
    const harness = await setup();
    expect(harness.gate.begin("confirm")).toBeUndefined();
    expect(harness.gate.begin("confirm")).toBe("busy");
    expect(harness.gate.begin("refresh")).toBe("busy");
    harness.session.stop();

    const nested = await setup();
    const answers: (string | undefined)[] = [];
    nested.session.subscribe(({ state }) => {
      if (state === "busy") answers.push(nested.gate.begin("confirm"));
    });
    expect(nested.gate.begin("confirm")).toBeUndefined();
    expect(answers).toEqual(["busy"]);
    expect(nested.errors).toEqual([]);
    nested.session.stop();
  });

  it("refuses without changing the session: a running flow, a refresh or a sheet in the way", async () => {
    const busy = await setup("busy");
    expect(busy.gate.begin("confirm")).toBe("busy");
    expect(busy.gate.begin("refresh")).toBe("busy");
    expect(busy.session.current().state).toBe("busy");
    const sheet = await setup();
    sheet.setOccupied(true);
    expect(sheet.gate.begin("confirm")).toBe("sheet");
    expect(sheet.gate.begin("refresh")).toBe("sheet");
    expect(sheet.session.current().state).toBe("ready");
    busy.session.stop();
    sheet.session.stop();
  });
});

describe("busy", () => {
  it("follows the session and the sheets, and tells only about changes", async () => {
    const harness = await setup();
    const heard: boolean[] = [];
    harness.gate.busy.subscribe((isBusy) => {
      heard.push(isBusy);
    });
    expect(harness.gate.busy.getState()).toBe(false);
    harness.session.send({ type: "flow.start" });
    harness.session.send({ type: "flow.start" });
    harness.session.send({ type: "flow.expired" });
    harness.setOccupied(true);
    harness.setOccupied(false);
    expect(heard).toEqual([true]);
    harness.session.stop();
  });

  it("follows a sheet and a refresh while the session is ready", async () => {
    const harness = await setup();
    const heard: boolean[] = [];
    harness.gate.busy.subscribe((isBusy) => {
      heard.push(isBusy);
    });
    harness.setOccupied(true);
    harness.setOccupied(true);
    harness.setOccupied(false);
    harness.session.send({ type: "refresh.start" });
    harness.session.send({ type: "refresh.end" });
    expect(heard).toEqual([true, false, true, false]);
    harness.session.stop();
  });

  it("starts true for a session that cannot start, and isolates a throwing listener", async () => {
    const expired = await setup("expired");
    expect(expired.gate.busy.getState()).toBe(true);
    expired.session.stop();
    const harness = await setup();
    const heard: boolean[] = [];
    harness.gate.busy.subscribe(() => {
      throw new Error("boom");
    });
    harness.gate.busy.subscribe((isBusy) => {
      heard.push(isBusy);
    });
    harness.session.send({ type: "flow.start" });
    expect(heard).toEqual([true]);
    expect(harness.errors).toHaveLength(1);
    harness.session.stop();
  });
});
