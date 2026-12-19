// Tests for the start gate: every kind against every session state, with and without a sheet in the way; the one call that
// checks and starts; and the busy store the wallet buttons follow.
import { describe, expect, it } from "vitest";

import { typedKeys } from "../lib/narrow.js";
import type { SessionFlowEvent, SessionMachineState } from "./session-machine.js";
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

// `isQueued`: the session takes a sent event after the current listener returns, as the real actor does for a send made from a listener.
function setup(initial: SessionMachineState = "ready", isQueued = false) {
  let phase = initial;
  let isOccupied = false;
  let exceptId: string | undefined;
  const sent: SessionFlowEvent[] = [];
  const sessionListeners: (() => void)[] = [];
  const sheetListeners = new Set<() => void>();
  const errors: unknown[] = [];
  const gate = createStartGate({
    session: {
      startRefusal: () => (phase === "ready" ? undefined : phase),
      send: (event) => {
        sent.push(event);
        if (!isQueued) moveFor(event);
      },
      subscribe: (listener) => {
        sessionListeners.push(() => {
          listener({
            state: phase,
            expiry: undefined,
            list: undefined,
            failure: undefined,
            bug: undefined,
          });
        });
      },
    },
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
    onError: (error) => errors.push(error),
  });
  function moveFor(event: SessionFlowEvent): void {
    api.setPhase(event.type === "refresh.start" ? "refreshing" : "busy");
  }
  const api = {
    gate,
    sent,
    // Processes the queued events.
    deliver() {
      for (const event of sent) moveFor(event);
    },
    errors,
    exceptId: () => exceptId,
    setPhase(next: SessionMachineState) {
      phase = next;
      for (const tell of sessionListeners) tell();
    },
    setOccupied(next: boolean) {
      isOccupied = next;
      for (const tell of sheetListeners) tell();
    },
  };
  return api;
}

describe("check", () => {
  it.each(
    typedKeys(NOT_READY).flatMap((phase) => typedKeys(KINDS).map((kind) => [phase, kind] as const)),
  )("answers the session's own word for every kind: %s + %s", (phase, kind) => {
    for (const isOccupied of [false, true]) {
      const harness = setup(phase);
      harness.setOccupied(isOccupied);
      expect(harness.gate.check(kind)).toBe(NOT_READY[phase]);
    }
  });

  it.each(typedKeys(KINDS))("in a ready session, %s meets only a sheet in the way", (kind) => {
    const harness = setup();
    expect(harness.gate.check(kind)).toBeUndefined();
    harness.setOccupied(true);
    // The sheet's own confirm runs inside its occupied sheet.
    expect(harness.gate.check(kind)).toBe(kind === "wallet-confirm" ? undefined : "sheet");
  });

  it("does not count the sheet that asks, and starts nothing", () => {
    const harness = setup();
    harness.setOccupied(true);
    harness.gate.check("click", "sheet-7");
    expect(harness.exceptId()).toBe("sheet-7");
    expect(harness.sent).toEqual([]);
  });
});

describe("begin", () => {
  it("starts a flow or a refresh with the session machine's own event, and only when nothing refuses", () => {
    const sent = (kind: "confirm" | "wallet-confirm" | "refresh") => {
      const harness = setup();
      expect(harness.gate.begin(kind)).toBeUndefined();
      return harness.sent;
    };
    expect(sent("confirm")).toEqual([{ type: "flow.start" }]);
    expect(sent("wallet-confirm")).toEqual([{ type: "flow.start" }]);
    expect(sent("refresh")).toEqual([{ type: "refresh.start" }]);
  });

  it("accepts one start only while the session has not yet taken a queued one", () => {
    const harness = setup("ready", true);
    expect(harness.gate.begin("confirm")).toBeUndefined();
    expect(harness.gate.begin("confirm")).toBe("busy");
    expect(harness.gate.begin("refresh")).toBe("busy");
    expect(harness.sent).toEqual([{ type: "flow.start" }]);
    harness.deliver();
    expect(harness.gate.begin("confirm")).toBe("busy");
  });

  it("refuses without sending: a running flow, a refresh or a sheet in the way", () => {
    const busy = setup("busy");
    expect(busy.gate.begin("confirm")).toBe("busy");
    expect(busy.gate.begin("refresh")).toBe("busy");
    const sheet = setup();
    sheet.setOccupied(true);
    expect(sheet.gate.begin("confirm")).toBe("sheet");
    expect(sheet.gate.begin("refresh")).toBe("sheet");
    expect([...busy.sent, ...sheet.sent]).toEqual([]);
  });
});

describe("busy", () => {
  it("follows the session and the sheets, and tells only about changes", () => {
    const harness = setup();
    const heard: boolean[] = [];
    harness.gate.busy.subscribe((state) => {
      heard.push(state);
    });
    expect(harness.gate.busy.getState()).toBe(false);
    harness.setPhase("busy");
    harness.setPhase("busy");
    harness.setPhase("ready");
    harness.setOccupied(true);
    harness.setOccupied(true);
    harness.setOccupied(false);
    harness.setPhase("refreshing");
    harness.setPhase("completed");
    expect(heard).toEqual([true, false, true, false, true]);
  });

  it("starts true for a session that cannot start, and isolates a throwing listener", () => {
    expect(setup("expired").gate.busy.getState()).toBe(true);
    const harness = setup();
    const heard: boolean[] = [];
    harness.gate.busy.subscribe(() => {
      throw new Error("boom");
    });
    harness.gate.busy.subscribe((state) => {
      heard.push(state);
    });
    harness.setPhase("busy");
    expect(heard).toEqual([true]);
    expect(harness.errors).toHaveLength(1);
  });
});
