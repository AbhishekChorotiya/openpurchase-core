// Tests for pausableTimeoutSignal: pause stops the clock until every pause is released, then it restarts with the time left, the parent aborts it.
import { describe, expect, it } from "vitest";

import type { ClockPort } from "../ports/clock.js";
import { pausableTimeoutSignal, TimeoutError } from "./async.js";

function fakeClock() {
  let now = 0;
  let nextHandle = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const clock: ClockPort = {
    now: () => now,
    setTimeout: (callback, ms) => {
      timers.set(++nextHandle, { at: now + ms, callback });
      return nextHandle;
    },
    clearTimeout: (handle) => {
      if (typeof handle === "number") timers.delete(handle);
    },
  };
  return {
    clock,
    pending: (): number => timers.size,
    advance: (ms: number): void => {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= target)
          .sort(([, a], [, b]) => a.at - b.at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].callback();
      }
      now = target;
    },
  };
}

describe("pausableTimeoutSignal", () => {
  it("aborts with a TimeoutError after the delay", () => {
    const { clock, advance } = fakeClock();
    const deadline = pausableTimeoutSignal(1000, { clock });
    advance(999);
    expect(deadline.signal.aborted).toBe(false);
    advance(1);
    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.signal.reason).toBeInstanceOf(TimeoutError);
  });

  it("does not run while paused, and resumes with the time that was left", () => {
    const { clock, advance } = fakeClock();
    const deadline = pausableTimeoutSignal(1000, { clock });
    advance(400);
    const release = deadline.pause();
    advance(100_000);
    expect(deadline.signal.aborted).toBe(false);

    release();
    advance(599);
    expect(deadline.signal.aborted).toBe(false);
    advance(1);
    expect(deadline.signal.aborted).toBe(true);
  });

  it("keeps the clock stopped until every overlapping pause is released", () => {
    const { clock, advance } = fakeClock();
    const deadline = pausableTimeoutSignal(1000, { clock });
    advance(300);
    const first = deadline.pause();
    advance(300);
    const second = deadline.pause();
    first();
    advance(100_000);
    expect(deadline.signal.aborted).toBe(false);
    second();
    advance(699);
    expect(deadline.signal.aborted).toBe(false);
    advance(1);
    expect(deadline.signal.aborted).toBe(true);
  });

  it("counts a release once, so a double release does not end another pause", () => {
    const { clock, advance } = fakeClock();
    const deadline = pausableTimeoutSignal(1000, { clock });
    const first = deadline.pause();
    deadline.pause();
    first();
    first();
    advance(100_000);
    expect(deadline.signal.aborted).toBe(false);
  });

  it("runs again after a released pause is released twice", () => {
    const { clock, advance } = fakeClock();
    const deadline = pausableTimeoutSignal(1000, { clock });
    advance(300);
    const release = deadline.pause();
    advance(300);
    release();
    release();
    advance(699);
    expect(deadline.signal.aborted).toBe(false);
    advance(1);
    expect(deadline.signal.aborted).toBe(true);
  });

  it("follows the parent signal, also while paused", () => {
    const { clock } = fakeClock();
    const parent = new AbortController();
    const deadline = pausableTimeoutSignal(1000, { clock, signal: parent.signal });
    deadline.pause();
    parent.abort("destroyed");
    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.signal.reason).toBe("destroyed");
  });

  it("is aborted at once by an already aborted parent", () => {
    const { clock, pending } = fakeClock();
    const parent = new AbortController();
    parent.abort("early");
    const deadline = pausableTimeoutSignal(1000, { clock, signal: parent.signal });
    expect(deadline.signal.aborted).toBe(true);
    deadline.pause()();
    expect(pending()).toBe(0);
  });

  it("leaves no timer behind after clear, even when resumed", () => {
    const { clock, pending } = fakeClock();
    const deadline = pausableTimeoutSignal(1000, { clock });
    const release = deadline.pause();
    deadline.clear();
    release();
    expect(pending()).toBe(0);

    const running = pausableTimeoutSignal(1000, { clock });
    running.clear();
    expect(pending()).toBe(0);
  });
});
