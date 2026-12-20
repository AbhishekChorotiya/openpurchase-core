// Tests for the one rule that picks a wallet's environment.
import { describe, expect, it } from "vitest";

import { NO_CONTACTS, walletEnvironment } from "./sheet-options.js";

describe("walletEnvironment", () => {
  it.each([
    ["production", "pk_prd_abc", "PRODUCTION"],
    ["production", "pk_snd_abc", "TEST"],
    ["production", "pk_dev_abc", "TEST"],
    ["test", "pk_prd_abc", "TEST"],
    ["test", "pk_snd_abc", "TEST"],
  ] as const)("a %s build with %s runs %s", (build, publishableKey, expected) => {
    expect(walletEnvironment({ build, publishableKey })).toBe(expected);
  });
});

describe("NO_CONTACTS", () => {
  it("asks for nothing", () => {
    expect(Object.values(NO_CONTACTS)).toEqual([false, false, false, false]);
  });
});
