// Tests for createIdGenerator.
import { describe, expect, it } from "vitest";

import type { ClockPort } from "../ports/clock.js";
import type { RandomPort } from "../ports/random.js";
import { createIdGenerator } from "./ids.js";

function fakePorts(nowMs: number): { clock: ClockPort; random: RandomPort } {
  return {
    clock: { now: () => nowMs, setTimeout: () => 0, clearTimeout: () => undefined },
    random: { getRandomValues: (array) => array.fill(7) },
  };
}

describe("createIdGenerator", () => {
  it("generates uuid v7", () => {
    const id = createIdGenerator(fakePorts(1_700_000_000_000))();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("is deterministic for the same clock and randomness", () => {
    expect(createIdGenerator(fakePorts(1_700_000_000_000))()).toBe(
      createIdGenerator(fakePorts(1_700_000_000_000))(),
    );
  });

  it("orders ids by clock time", () => {
    const earlier = createIdGenerator(fakePorts(1_700_000_000_000))();
    const later = createIdGenerator(fakePorts(1_700_000_000_001))();
    expect(later > earlier).toBe(true);
  });
});
