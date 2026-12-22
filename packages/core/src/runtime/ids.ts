// Deterministic id generation from the clock and random ports.
import { v7 } from "uuid";

import type { ClockPort } from "../ports/clock.js";
import type { RandomPort } from "../ports/random.js";

// Time and randomness come from ports, so ids are deterministic in tests and need no RN polyfill.
export function createIdGenerator({
  clock,
  random,
}: {
  clock: ClockPort;
  random: RandomPort;
}): () => string {
  return () => v7({ msecs: clock.now(), random: random.getRandomValues(new Uint8Array(16)) });
}
