// Asymmetric matchers for expected values: vitest types them `any`, which a typed expected object must not carry.
import { expect } from "vitest";

export function anyNumber(): unknown {
  return expect.any(Number);
}

export function objectMatching(expected: object): unknown {
  return expect.objectContaining(expected);
}
