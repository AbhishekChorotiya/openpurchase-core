// Tests for the wallet sheet table: every state against every event, written by hand from the rules (never generated from the
// table), and the properties the table promises: bounded timers, one answer for "occupied".
import { describe, expect, it } from "vitest";

import { typedKeys } from "../../lib/narrow.js";
import { markSensitive } from "../../lib/sensitive.js";
import {
  isOccupied,
  MAX_ORDERS_PER_SHEET,
  MAX_SHEET_HOLD_MS,
  type SheetMachineEvent,
  type SheetMachineState,
  sheetTimers,
  sheetTransition,
} from "./sheet-machine.js";

type StateType = SheetMachineState["type"];
type EventType = SheetMachineEvent["type"];

// One sample of every state and event. A new member is a compile error until it has a sample and a row below.
const states = {
  idle: { type: "idle", orders: 0 },
  open: { type: "open", orders: 0, orderId: undefined },
  ordering: { type: "ordering", orders: 1, attempt: 1 },
  authorized: { type: "authorized", orders: 0 },
  held: { type: "held", orders: 0, holdId: "h1", holdMs: 1_000, isSheetOpen: false },
  confirming: { type: "confirming", orders: 0 },
  closed: { type: "closed", reason: "released" },
} satisfies Record<StateType, SheetMachineState>;

const events = {
  click: { type: "click" },
  "order.begin": { type: "order.begin" },
  "order.issued": { type: "order.issued", attempt: 1, orderId: markSensitive("ORDER") },
  "order.failed": { type: "order.failed", attempt: 1 },
  cancel: { type: "cancel" },
  release: { type: "release" },
  authorize: { type: "authorize" },
  hold: { type: "hold", holdId: "h1", holdMs: 1_000, isSheetOpen: false },
  resume: { type: "resume", holdId: "h1", input: {} },
  finish: { type: "finish", keepsSheet: false },
  invalidate: { type: "invalidate" },
  destroy: { type: "destroy" },
  "cap.due": { type: "cap.due" },
  "hold.due": { type: "hold.due" },
} satisfies Record<EventType, SheetMachineEvent>;

// What each cell must do: the next state's type, or `!` and the state that refuses it.
const expected: Record<StateType, Record<EventType, string>> = {
  idle: {
    click: "open",
    "order.begin": "ordering",
    "order.issued": "!idle",
    "order.failed": "!idle",
    cancel: "!idle",
    release: "closed",
    authorize: "authorized",
    hold: "!idle",
    resume: "!idle",
    finish: "!idle",
    invalidate: "closed",
    destroy: "closed",
    "cap.due": "!idle",
    "hold.due": "!idle",
  },
  open: {
    click: "open",
    "order.begin": "ordering",
    "order.issued": "!open",
    "order.failed": "!open",
    cancel: "idle",
    release: "closed",
    authorize: "authorized",
    hold: "!open",
    resume: "!open",
    finish: "!open",
    invalidate: "!open",
    destroy: "closed",
    "cap.due": "idle",
    "hold.due": "!open",
  },
  ordering: {
    click: "!ordering",
    "order.begin": "!ordering",
    "order.issued": "open",
    "order.failed": "idle",
    cancel: "idle",
    release: "closed",
    authorize: "!ordering",
    hold: "!ordering",
    resume: "!ordering",
    finish: "!ordering",
    invalidate: "!ordering",
    destroy: "closed",
    "cap.due": "idle",
    "hold.due": "!ordering",
  },
  authorized: {
    click: "!authorized",
    "order.begin": "!authorized",
    "order.issued": "!authorized",
    "order.failed": "!authorized",
    cancel: "!authorized",
    release: "!authorized",
    authorize: "!authorized",
    hold: "held",
    resume: "!authorized",
    finish: "idle",
    invalidate: "!authorized",
    destroy: "closed",
    "cap.due": "!authorized",
    "hold.due": "!authorized",
  },
  held: {
    click: "!held",
    "order.begin": "!held",
    "order.issued": "!held",
    "order.failed": "!held",
    cancel: "!held",
    release: "closed",
    authorize: "!held",
    hold: "!held",
    resume: "confirming",
    finish: "idle",
    invalidate: "!held",
    destroy: "closed",
    "cap.due": "!held",
    "hold.due": "idle",
  },
  confirming: {
    click: "!confirming",
    "order.begin": "!confirming",
    "order.issued": "!confirming",
    "order.failed": "!confirming",
    cancel: "!confirming",
    release: "!confirming",
    authorize: "!confirming",
    hold: "!confirming",
    resume: "!confirming",
    finish: "idle",
    invalidate: "!confirming",
    destroy: "closed",
    "cap.due": "!confirming",
    "hold.due": "!confirming",
  },
  closed: {
    click: "!closed",
    "order.begin": "!closed",
    "order.issued": "!closed",
    "order.failed": "!closed",
    cancel: "!closed",
    release: "!closed",
    authorize: "!closed",
    hold: "!closed",
    resume: "!closed",
    finish: "!closed",
    invalidate: "!closed",
    destroy: "!closed",
    "cap.due": "!closed",
    "hold.due": "!closed",
  },
};

const stateTypes = typedKeys(states);
const outcome = (state: SheetMachineState, event: SheetMachineEvent): string => {
  const moved = sheetTransition(state, event);
  return "refused" in moved ? `!${moved.refused}` : moved.to.type;
};

describe("sheetTransition", () => {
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

  it("stops at the order cap and counts every attempt, failed ones included", () => {
    let state: SheetMachineState = { type: "idle", orders: 0 };
    for (let count = 1; count <= MAX_ORDERS_PER_SHEET; count += 1) {
      const moved = sheetTransition(state, events["order.begin"]);
      if ("refused" in moved) throw new Error("expected an order");
      expect(moved.to).toMatchObject({ type: "ordering", orders: count, attempt: count });
      const failed = sheetTransition(moved.to, { type: "order.failed", attempt: count });
      if ("refused" in failed) throw new Error("expected idle");
      state = failed.to;
    }
    expect(sheetTransition(state, events["order.begin"])).toEqual({ refused: "limit" });
    expect(
      sheetTransition({ type: "open", orders: 3, orderId: undefined }, events["order.begin"]),
    ).toEqual({
      refused: "limit",
    });
  });

  it("refuses an answer to another attempt as stale and keeps the order", () => {
    const state: SheetMachineState = { type: "ordering", orders: 2, attempt: 2 };
    expect(sheetTransition(state, events["order.issued"])).toEqual({ refused: "stale" });
    expect(sheetTransition(state, events["order.failed"])).toEqual({ refused: "stale" });
  });

  it("keeps the issued order id through a second click and drops it at a cancel", () => {
    const orderId = markSensitive("ORDER");
    const open: SheetMachineState = { type: "open", orders: 1, orderId };
    expect(sheetTransition(open, events.click)).toEqual({ to: open });
    expect(sheetTransition(open, events.cancel)).toEqual({ to: { type: "idle", orders: 1 } });
  });

  it("refuses a resume of another hold as stale", () => {
    expect(sheetTransition(states.held, { type: "resume", holdId: "other", input: {} })).toEqual({
      refused: "stale",
    });
  });

  it("ends a hold at the cancel of a sheet that is still on screen, and ignores the cancel of a closed one", () => {
    const onScreen: SheetMachineState = { ...states.held, isSheetOpen: true };
    expect(outcome(onScreen, events.cancel)).toBe("idle");
    expect(outcome(states.held, events.cancel)).toBe("!held");
  });

  it("keeps the sheet open after a flow that asks for another try, and never after a refusal of the table", () => {
    const keeps: SheetMachineEvent = { type: "finish", keepsSheet: true };
    expect(outcome(states.confirming, keeps)).toBe("open");
    expect(outcome(states.authorized, keeps)).toBe("open");
    expect(outcome(states.held, keeps)).toBe("idle");
  });

  it("counts a sheet as occupied in every state but idle and closed", () => {
    expect(stateTypes.filter((type) => isOccupied(states[type])).sort()).toEqual([
      "authorized",
      "confirming",
      "held",
      "open",
      "ordering",
    ]);
  });
});

describe("sheetTimers", () => {
  it("names one cap from the click through its orders, and the hold's own timer", () => {
    expect(sheetTimers(states.open)).toEqual([
      { key: "cap", after: MAX_SHEET_HOLD_MS, event: { type: "cap.due" } },
    ]);
    expect(sheetTimers(states.ordering)).toEqual(sheetTimers(states.open));
    expect(sheetTimers(states.held)).toEqual([
      { key: "hold", after: 1_000, event: { type: "hold.due" } },
    ]);
  });

  it("names no timer in a state with a flow or none running", () => {
    for (const type of ["idle", "authorized", "confirming", "closed"] as const) {
      expect(sheetTimers(states[type])).toEqual([]);
    }
  });

  it("only names a timer its state accepts, and the next state does not name it again", () => {
    for (const type of stateTypes) {
      for (const timer of sheetTimers(states[type])) {
        const moved = sheetTransition(states[type], timer.event);
        if ("refused" in moved) throw new Error(`${type} refuses its own ${timer.key} timer`);
        expect(sheetTimers(moved.to).map((next) => next.key)).not.toContain(timer.key);
      }
    }
  });
});
