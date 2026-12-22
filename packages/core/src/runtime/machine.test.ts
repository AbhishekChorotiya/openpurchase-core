// Tests for the transition-table runtime: the holder's order and isolation, timers on elapsed time, and `until`.
import { describe, expect, it } from "vitest";

import type { ClockPort } from "../ports/clock.js";
import { armTimers, createHolder, type Moved, until } from "./machine.js";

type State = "off" | "on" | "done";
type Event = "toggle" | "finish" | "timeout" | "poke";
type Refusal = State | "unknown";

function transition(state: State, event: Event): Moved<State, Refusal> {
  switch (state) {
    case "off":
      return event === "toggle" ? { to: "on" } : { refused: state };
    case "on":
      switch (event) {
        case "toggle":
          return { to: "off" };
        case "finish":
        case "timeout":
          return { to: "done" };
        case "poke":
          return { to: "on" };
      }
      return { refused: "unknown" };
    case "done":
      return { refused: state };
  }
}

// A clock that moves only when told; `now` is wrong on purpose: the timers must never read it.
function fakeClock() {
  let nextHandle = 0;
  const pending = new Map<number, { readonly at: number; readonly callback: () => void }>();
  let elapsed = 0;
  const clock: ClockPort = {
    now: () => {
      throw new Error("elapsed-time timers must not read the clock");
    },
    setTimeout: (callback, ms) => {
      nextHandle += 1;
      pending.set(nextHandle, { at: elapsed + ms, callback });
      return nextHandle;
    },
    clearTimeout: (handle) => {
      if (typeof handle === "number") pending.delete(handle);
    },
  };
  return {
    clock,
    count: () => pending.size,
    advance: (ms: number) => {
      const target = elapsed + ms;
      for (;;) {
        const due = [...pending.entries()]
          .filter(([, one]) => one.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        elapsed = due[1].at;
        pending.delete(due[0]);
        due[1].callback();
      }
      elapsed = target;
    },
  };
}

describe("createHolder", () => {
  it("applies an event at once and answers a refusal at once", () => {
    const holder = createHolder<State, Event, Refusal>("off", transition, () => undefined);
    expect(holder.dispatch("finish")).toBe("off");
    expect(holder.get()).toBe("off");
    expect(holder.dispatch("toggle")).toBeUndefined();
    expect(holder.get()).toBe("on");
  });

  it("tells listeners in order, also for an event sent from a listener, and only about accepted events", () => {
    const holder = createHolder<State, Event, Refusal>("off", transition, () => undefined);
    const heard: string[] = [];
    holder.subscribe((state, previous, event) => {
      heard.push(`a:${previous}>${state}:${event}`);
      if (event === "toggle" && state === "on") holder.dispatch("finish");
    });
    holder.subscribe((state, previous, event) => {
      heard.push(`b:${previous}>${state}:${event}`);
    });
    holder.dispatch("finish");
    holder.dispatch("toggle");
    expect(heard).toEqual([
      "a:off>on:toggle",
      "b:off>on:toggle",
      "a:on>done:finish",
      "b:on>done:finish",
    ]);
  });

  it("isolates a throwing listener: the others hear, the caller gets its answer, onError is called once", () => {
    const errors: unknown[] = [];
    const holder = createHolder<State, Event, Refusal>("off", transition, (error) => {
      errors.push(error);
    });
    const heard: State[] = [];
    holder.subscribe(() => {
      throw new Error("boom");
    });
    holder.subscribe((state) => {
      heard.push(state);
    });
    expect(holder.dispatch("toggle")).toBeUndefined();
    expect(heard).toEqual(["on"]);
    expect(errors).toHaveLength(1);
    expect(holder.dispatch("poke")).toBeUndefined();
    expect(heard).toEqual(["on", "on"]);
  });

  it("keeps a queued notification when a listener throws during a nested dispatch", () => {
    const holder = createHolder<State, Event, Refusal>("off", transition, () => undefined);
    const heard: string[] = [];
    holder.subscribe((state, previous, event) => {
      if (event === "toggle") holder.dispatch("finish");
      if (state === "on") throw new Error("boom");
    });
    holder.subscribe((state) => {
      heard.push(state);
    });
    holder.dispatch("toggle");
    expect(heard).toEqual(["on", "done"]);
  });

  it("does not tell a listener that unsubscribed during the round, nor about an event queued before it left", () => {
    const holder = createHolder<State, Event, Refusal>("off", transition, () => undefined);
    const heard: State[] = [];
    let stopLater = (): void => undefined;
    holder.subscribe((state, previous, event) => {
      if (event === "toggle") {
        holder.dispatch("finish");
        stopLater();
      }
    });
    stopLater = holder.subscribe((state) => {
      heard.push(state);
    });
    holder.dispatch("toggle");
    expect(heard).toEqual([]);
  });

  it("still tells everyone, in order, when onError itself throws", () => {
    const holder = createHolder<State, Event, Refusal>("off", transition, () => {
      throw new Error("reporter");
    });
    const heard: State[] = [];
    holder.subscribe((state, previous, event) => {
      if (event === "toggle") holder.dispatch("finish");
      throw new Error("boom");
    });
    holder.subscribe((state) => {
      heard.push(state);
    });
    expect(holder.dispatch("toggle")).toBeUndefined();
    expect(heard).toEqual(["on", "done"]);
    expect(holder.dispatch("finish")).toBe("done");
    expect(heard).toEqual(["on", "done"]);
  });

  it("stops telling a listener that unsubscribed", () => {
    const holder = createHolder<State, Event, Refusal>("off", transition, () => undefined);
    const heard: State[] = [];
    const stop = holder.subscribe((state) => {
      heard.push(state);
    });
    stop();
    holder.dispatch("toggle");
    expect(heard).toEqual([]);
  });
});

describe("armTimers", () => {
  const timers = (state: State) =>
    state === "on" ? [{ key: "t", after: 100, event: "timeout" as const }] : [];

  it("arms what the state names, keeps a timer across states that name it, and clears the rest", () => {
    const { clock, advance, count } = fakeClock();
    const holder = createHolder<State, Event, Refusal>("off", transition, () => undefined);
    armTimers(holder, timers, clock);
    expect(count()).toBe(0);
    holder.dispatch("toggle");
    expect(count()).toBe(1);
    advance(60);
    holder.dispatch("poke");
    advance(39);
    expect(holder.get()).toBe("on");
    advance(1);
    expect(holder.get()).toBe("done");
    expect(count()).toBe(0);
  });

  it("clears the timer when the state is left and re-arms it in full on a new entry", () => {
    const { clock, advance, count } = fakeClock();
    const holder = createHolder<State, Event, Refusal>("off", transition, () => undefined);
    armTimers(holder, timers, clock);
    holder.dispatch("toggle");
    advance(90);
    holder.dispatch("toggle");
    expect(count()).toBe(0);
    holder.dispatch("toggle");
    advance(99);
    expect(holder.get()).toBe("on");
    advance(1);
    expect(holder.get()).toBe("done");
  });

  it("re-arms a timer whose time changed, and stops everything on stop", () => {
    const { clock, advance, count } = fakeClock();
    const holder = createHolder<State, Event, Refusal>("off", transition, () => undefined);
    let after = 100;
    const stop = armTimers(
      holder,
      (state) => (state === "on" ? [{ key: "t", after, event: "timeout" as const }] : []),
      clock,
    );
    holder.dispatch("toggle");
    after = 50;
    holder.dispatch("poke");
    advance(50);
    expect(holder.get()).toBe("done");
    holder.dispatch("toggle");
    expect(holder.get()).toBe("done");
    expect(count()).toBe(0);
    stop();
  });

  it("starts the timers of a state that already is", () => {
    const { clock, advance } = fakeClock();
    const holder = createHolder<State, Event, Refusal>("on", transition, () => undefined);
    armTimers(holder, timers, clock);
    advance(100);
    expect(holder.get()).toBe("done");
  });
});

describe("until", () => {
  it("resolves at once for a state that is done, and else with the state and the event that made it", async () => {
    const holder = createHolder<State, Event, Refusal>("off", transition, () => undefined);
    expect(await until(holder, (state) => state === "off")).toEqual({
      state: "off",
      event: undefined,
    });
    const waiting = until(holder, (state) => state === "done");
    holder.dispatch("toggle");
    holder.dispatch("finish");
    expect(await waiting).toEqual({ state: "done", event: "finish" });
  });
});
