// Tests for the snapshot store: replace-not-merge, frozen snapshots, the same snapshot is no change, isolated listeners.
import { describe, expect, it } from "vitest";

import { createSnapshotStore } from "./snapshot-store.js";
import type { SessionSnapshot } from "./snapshot.js";

const snapshot = (state: SessionSnapshot["state"], amount = 1): SessionSnapshot => ({
  id: "pay_1",
  state,
  payment: { id: "pay_1", status: "requires_payment_method", amount, kind: "payment" },
  paymentMethods: [],
  savedPaymentMethods: [],
});

const ignore = (): void => undefined;

describe("createSnapshotStore", () => {
  it("holds the latest snapshot whole and frozen, and tells listeners the previous one", () => {
    const first = snapshot("ready");
    const second = snapshot("busy", 2);
    const store = createSnapshotStore(first, ignore);
    const heard: [SessionSnapshot, SessionSnapshot][] = [];
    store.readable.subscribe((state, previous) => {
      heard.push([state, previous]);
    });
    store.write(second);
    expect(store.readable.getState()).toBe(second);
    expect(Object.isFrozen(second)).toBe(true);
    expect(Object.isFrozen(first)).toBe(true);
    expect(heard).toEqual([[second, first]]);
  });

  it("does not tell anyone when the same snapshot is written again", () => {
    const first = snapshot("ready");
    const store = createSnapshotStore(first, ignore);
    let count = 0;
    store.readable.subscribe(() => {
      count += 1;
    });
    store.write(first);
    expect(count).toBe(0);
  });

  it("sends a throwing listener to onError without stopping the others or the write", () => {
    const errors: unknown[] = [];
    const store = createSnapshotStore(snapshot("ready"), (error) => {
      errors.push(error);
    });
    const heard: string[] = [];
    store.readable.subscribe(() => {
      throw new Error("boom");
    });
    store.readable.subscribe((state) => {
      heard.push(state.state);
    });
    store.write(snapshot("busy"));
    expect(heard).toEqual(["busy"]);
    expect(errors).toHaveLength(1);
  });

  it("stops telling a listener that unsubscribed", () => {
    const store = createSnapshotStore(snapshot("ready"), ignore);
    let count = 0;
    const stop = store.readable.subscribe(() => {
      count += 1;
    });
    stop();
    store.write(snapshot("busy"));
    expect(count).toBe(0);
  });
});
