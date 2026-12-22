// Tests for the session table: every state against every event, written by hand from the rules (never generated from the
// table), the guards, the expiry reason and the expiry timer.
import { describe, expect, it } from "vitest";

import { toOpError } from "../../api/failures/map-api-failure.js";
import { SensitiveIntentPrefill } from "../../api/readers/intent-prefill.js";
import type { PaymentMethodList } from "../../api/readers/payment-method-list.js";
import { typedKeys } from "../../lib/narrow.js";
import { err, ok } from "../../lib/result.js";
import { messagesEn } from "../gateway/create-gateway.js";
import {
  type SessionMachineState,
  type SessionTableEvent,
  type SessionTableState,
  type ListSubject,
  PAYMENT_LIST_SUBJECT,
  sessionTable,
} from "./session-machine.js";

type EventType = SessionTableEvent["type"];

const NOW = 1_000;
const table = sessionTable(() => NOW, PAYMENT_LIST_SUBJECT);

const listWith = (
  status: "requires_payment_method" | "succeeded",
  expiresAt?: number,
): PaymentMethodList => ({
  payment: {
    id: "pay_1",
    status,
    amount: 1,
    kind: "payment",
    ...(expiresAt === undefined ? {} : { expiresAt: new Date(expiresAt).toISOString() }),
  },
  paymentMethods: [],
  savedPaymentMethods: [],
  savedFunding: new Map(),
  cardNetworksByType: {},
  prefill: new SensitiveIntentPrefill(),
  hasEmail: false,
  intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
});

// The expiry of every sample is already past, so `expiry.due` in a live state ends the session.
const open = listWith("requires_payment_method", NOW - 500);
const at = (type: SessionMachineState): SessionTableState => ({
  type,
  expiry: undefined,
  list: type === "loading" || type === "failed" ? undefined : open,
  failure: undefined,
  bug: undefined,
});

const states = {
  loading: at("loading"),
  ready: at("ready"),
  refreshing: at("refreshing"),
  busy: at("busy"),
  completed: at("completed"),
  expired: at("expired"),
  failed: at("failed"),
  destroyed: at("destroyed"),
} satisfies Record<SessionMachineState, SessionTableState>;

// One sample of every event. A new member is a compile error until it has a sample and a column below.
const events = {
  "flow.start": { type: "flow.start" },
  "flow.end": { type: "flow.end", ended: open.payment },
  "flow.expired": { type: "flow.expired" },
  "refresh.start": { type: "refresh.start" },
  "list.refreshed": { type: "list.refreshed", list: listWith("requires_payment_method") },
  "refresh.end": { type: "refresh.end" },
  "session.destroy": { type: "session.destroy" },
  "load.done": { type: "load.done", result: ok(listWith("requires_payment_method")) },
  "load.threw": { type: "load.threw", bug: new Error("boom") },
  "expiry.due": { type: "expiry.due" },
} satisfies Record<EventType, SessionTableEvent>;

// What each cell must do: the next state, or `!` and the state that refuses it.
const expected: Record<SessionMachineState, Record<EventType, string>> = {
  loading: {
    "flow.start": "!loading",
    "flow.end": "!loading",
    "flow.expired": "!loading",
    "refresh.start": "!loading",
    "list.refreshed": "!loading",
    "refresh.end": "!loading",
    "session.destroy": "destroyed",
    "load.done": "ready",
    "load.threw": "failed",
    "expiry.due": "!loading",
  },
  ready: {
    "flow.start": "busy",
    "flow.end": "!ready",
    "flow.expired": "!ready",
    "refresh.start": "refreshing",
    "list.refreshed": "!ready",
    "refresh.end": "!ready",
    "session.destroy": "destroyed",
    "load.done": "!ready",
    "load.threw": "!ready",
    "expiry.due": "expired",
  },
  refreshing: {
    "flow.start": "!refreshing",
    "flow.end": "!refreshing",
    "flow.expired": "expired",
    "refresh.start": "!refreshing",
    "list.refreshed": "ready",
    "refresh.end": "ready",
    "session.destroy": "destroyed",
    "load.done": "!refreshing",
    "load.threw": "!refreshing",
    "expiry.due": "expired",
  },
  busy: {
    "flow.start": "!busy",
    "flow.end": "ready",
    "flow.expired": "expired",
    "refresh.start": "!busy",
    "list.refreshed": "!busy",
    "refresh.end": "!busy",
    "session.destroy": "destroyed",
    "load.done": "!busy",
    "load.threw": "!busy",
    "expiry.due": "!busy",
  },
  completed: {
    "flow.start": "!completed",
    "flow.end": "!completed",
    "flow.expired": "!completed",
    "refresh.start": "!completed",
    "list.refreshed": "!completed",
    "refresh.end": "!completed",
    "session.destroy": "destroyed",
    "load.done": "!completed",
    "load.threw": "!completed",
    "expiry.due": "!completed",
  },
  expired: {
    "flow.start": "!expired",
    "flow.end": "!expired",
    "flow.expired": "!expired",
    "refresh.start": "!expired",
    "list.refreshed": "!expired",
    "refresh.end": "!expired",
    "session.destroy": "destroyed",
    "load.done": "!expired",
    "load.threw": "!expired",
    "expiry.due": "!expired",
  },
  failed: {
    "flow.start": "!failed",
    "flow.end": "!failed",
    "flow.expired": "!failed",
    "refresh.start": "!failed",
    "list.refreshed": "!failed",
    "refresh.end": "!failed",
    "session.destroy": "!failed",
    "load.done": "!failed",
    "load.threw": "!failed",
    "expiry.due": "!failed",
  },
  destroyed: {
    "flow.start": "!destroyed",
    "flow.end": "!destroyed",
    "flow.expired": "!destroyed",
    "refresh.start": "!destroyed",
    "list.refreshed": "!destroyed",
    "refresh.end": "!destroyed",
    "session.destroy": "!destroyed",
    "load.done": "!destroyed",
    "load.threw": "!destroyed",
    "expiry.due": "!destroyed",
  },
};

const outcome = (state: SessionTableState, event: SessionTableEvent): string => {
  const moved = table.transition(state, event);
  return "refused" in moved ? `!${moved.refused}` : moved.to.type;
};

function movedTo(state: SessionTableState, event: SessionTableEvent): SessionTableState {
  const moved = table.transition(state, event);
  if ("refused" in moved) throw new Error(`refused by ${moved.refused}`);
  return moved.to;
}

describe("sessionTable.transition", () => {
  it.each(
    typedKeys(expected).flatMap((state) =>
      typedKeys(expected[state]).map((event) => [state, event, expected[state][event]] as const),
    ),
  )("%s + %s -> %s", (state, event, result) => {
    expect(outcome(states[state], events[event])).toBe(result);
  });

  it("lists every state and event in the grid", () => {
    expect(Object.keys(expected).sort()).toEqual(Object.keys(states).sort());
    for (const row of Object.values(expected)) {
      expect(Object.keys(row).sort()).toEqual(Object.keys(events).sort());
    }
  });

  it("loads into completed for a terminal payment, with the list", () => {
    const list = listWith("succeeded");
    const next = movedTo(states.loading, { type: "load.done", result: ok(list) });
    expect(next.type).toBe("completed");
    expect(next.list).toBe(list);
  });

  it("completes when a refreshed list or the flow's payment is terminal", () => {
    const refreshed = listWith("succeeded");
    expect(outcome(states.refreshing, { type: "list.refreshed", list: refreshed })).toBe(
      "completed",
    );
    const ended = movedTo(states.busy, {
      type: "flow.end",
      ended: { ...open.payment, status: "succeeded" },
    });
    expect(ended.type).toBe("completed");
    expect(ended.list?.payment.status).toBe("succeeded");
  });

  it("adopts the refreshed list and keeps the busy list's other fields", () => {
    const refreshed = listWith("requires_payment_method");
    const adopted = movedTo(states.refreshing, { type: "list.refreshed", list: refreshed });
    expect(adopted.type).toBe("ready");
    expect(adopted.list).toBe(refreshed);
    const payment = { ...open.payment, amount: 9 };
    expect(movedTo(states.busy, { type: "flow.end", ended: payment }).list).toEqual({
      ...open,
      payment,
    });
  });

  it("tells a failed load: expired for the backend's expiry, failed with the failure otherwise", () => {
    const expired = err({
      kind: "error" as const,
      error: toOpError("session_expired", messagesEn),
    });
    expect(outcome(states.loading, { type: "load.done", result: expired })).toBe("expired");
    const failure = { kind: "reconcile" as const, backendCode: "IR_14" };
    const failed = movedTo(states.loading, { type: "load.done", result: err(failure) });
    expect(failed.type).toBe("failed");
    expect(failed.failure).toBe(failure);
    const bug = new Error("boom");
    const threw = movedTo(states.loading, { type: "load.threw", bug });
    expect(threw.type).toBe("failed");
    expect(threw.bug).toBe(bug);
  });

  it("records why the session expired", () => {
    const reasons = (state: SessionTableState, event: SessionTableEvent) => {
      const moved = table.transition(state, event);
      return "to" in moved ? moved.to.expiry : "refused";
    };
    expect(reasons(states.ready, events["expiry.due"])).toBe("timer");
    expect(reasons(states.refreshing, events["expiry.due"])).toBe("timer");
    expect(reasons(states.refreshing, events["flow.expired"])).toBe("backend");
    expect(reasons(states.busy, events["flow.expired"])).toBe("backend");
  });

  it("stays in the state when the expiry timer fires early, and refuses it without an expiry", () => {
    const early = { ...states.ready, list: listWith("requires_payment_method", NOW + 5_000) };
    expect(movedTo(early, events["expiry.due"])).toBe(early);
    const refreshing = { ...states.refreshing, list: early.list };
    expect(movedTo(refreshing, events["expiry.due"])).toBe(refreshing);
    const never = { ...states.ready, list: listWith("requires_payment_method") };
    expect(outcome(never, events["expiry.due"])).toBe("!ready");
  });
});

describe("sessionTable.timers", () => {
  const withExpiry = (type: SessionMachineState, expiresAt?: number): SessionTableState => ({
    ...at(type),
    list: listWith("requires_payment_method", expiresAt),
  });

  it("names the expiry timer in ready and refreshing only, for the time left on the wall clock", () => {
    for (const type of typedKeys(states)) {
      const timers = table.timers(withExpiry(type, NOW + 4_000));
      if (type === "ready" || type === "refreshing") {
        expect(timers).toEqual([{ key: "expiry", after: 4_000, event: { type: "expiry.due" } }]);
      } else {
        expect(timers).toEqual([]);
      }
    }
  });

  it("names none without an expiry, fires at once for a past one, and clamps a long one", () => {
    expect(table.timers(withExpiry("ready"))).toEqual([]);
    expect(table.timers(withExpiry("ready", NOW - 1))[0]?.after).toBe(0);
    expect(table.timers(withExpiry("ready", NOW + 100 * 86_400_000))[0]?.after).toBe(2_147_483_647);
  });
});

describe("sessionTable with another list subject", () => {
  // A list that is not a payment: it ends with its own flag and expires on its own date.
  interface Box {
    readonly done: boolean;
    readonly until: string | undefined;
  }
  const subject: ListSubject<Box> = {
    expiresAt: (box) => box.until,
    isEnded: (box) => box.done,
    endFlow: (box) => ({ ...box, done: true }),
  };
  const boxes = sessionTable<Box>(() => NOW, subject);
  const state = (type: SessionMachineState, list: Box): SessionTableState<Box> => ({
    type,
    expiry: undefined,
    list,
    failure: undefined,
    bug: undefined,
  });

  it("completes on the subject's end, takes the flow's list from it and expires on its date", () => {
    const unfinished = { done: false, until: new Date(NOW - 1).toISOString() };
    expect(
      boxes.transition(state("busy", unfinished), { type: "flow.end", ended: open.payment }),
    ).toEqual({
      to: state("completed", { ...unfinished, done: true }),
    });
    expect(
      boxes.transition(state("loading", unfinished), {
        type: "load.done",
        result: ok({ ...unfinished, done: true }),
      }),
    ).toEqual({ to: state("completed", { ...unfinished, done: true }) });
    expect(boxes.transition(state("ready", unfinished), { type: "expiry.due" })).toEqual({
      to: { ...state("ready", unfinished), type: "expired", expiry: "timer" },
    });
    expect(boxes.timers(state("ready", { done: false, until: undefined }))).toEqual([]);
  });
});
