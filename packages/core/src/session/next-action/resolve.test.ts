// Tests for the next-action resolvers: URL policy, payload checks, DDC timeout clamp and unsupported types.
import { describe, expect, it } from "vitest";

import { resolveNextAction } from "./resolve.js";

const ddc = (data: unknown) => ({ type: "invoke_ddc", ddc_data: data });

describe("resolveNextAction", () => {
  it("navigates to the normalized redirect_to_url", () => {
    expect(
      resolveNextAction({ type: "redirect_to_url", redirect_to_url: "HTTPS://Bank.test/a b" }, {}),
    ).toEqual({ kind: "navigate", url: "https://bank.test/a%20b" });
  });

  it("treats a missing next_action as unsupported", () => {
    expect(resolveNextAction(undefined, {})).toEqual({ kind: "unsupported", type: "unknown" });
  });

  it.each(["display_voucher_information", "three_ds_invoke", "some_future_type"])(
    "treats %s as unsupported",
    (type) => {
      expect(resolveNextAction({ type }, {})).toEqual({ kind: "unsupported", type });
    },
  );

  it("does not resolve inherited object keys as types", () => {
    expect(resolveNextAction({ type: "constructor" }, {})).toEqual({
      kind: "unsupported",
      type: "constructor",
    });
  });

  it.each([
    [{ type: "redirect_to_url" }],
    [{ type: "redirect_to_url", redirect_to_url: 5 }],
    [ddc(undefined)],
    [ddc("x")],
    [ddc({})],
    [ddc({ iframe_url: 7 })],
  ])("flags a malformed payload %#", (payload) => {
    expect(resolveNextAction(payload, {}).kind).toBe("invalid");
  });

  it("rejects a URL the policy refuses, with the reason", () => {
    expect(
      resolveNextAction({ type: "redirect_to_url", redirect_to_url: "http://bank.test/" }, {}),
    ).toEqual({
      kind: "rejected",
      type: "redirect_to_url",
      context: "redirect_to_url",
      reason: "scheme",
    });
    expect(resolveNextAction(ddc({ iframe_url: "javascript:alert(1)" }), {})).toEqual({
      kind: "rejected",
      type: "invoke_ddc",
      context: "ddc",
      reason: "scheme",
    });
    expect(
      resolveNextAction(ddc({ iframe_url: "https://sdk.test/x" }), {
        sdkOrigin: "https://sdk.test",
      }),
    ).toMatchObject({ kind: "rejected", reason: "sdk_origin" });
  });

  it.each([
    [undefined, 10_000],
    [null, 10_000],
    ["5000", 10_000],
    [-1, 10_000],
    [Number.NaN, 10_000],
    [0, 1000],
    [250, 1000],
    [4000, 4000],
    [60_000, 15_000],
  ])("clamps timeout_ms %s to %s", (requested, expected) => {
    expect(
      resolveNextAction(ddc({ iframe_url: "https://ddc.test/f", timeout_ms: requested }), {}),
    ).toEqual({ kind: "ddc", url: "https://ddc.test/f", timeoutMs: expected });
  });
});
