// Tests for the next-action resolvers: URL policy, payload checks, DDC timeout clamp and unsupported types.
import { describe, expect, it } from "vitest";

import { readNextAction } from "../../api/readers/next-action.js";
import { planIdentity, resolveNextAction } from "./resolve.js";
import type { UrlPolicyOptions } from "../../lib/url-policy.js";

const resolve = (
  payload: { readonly type: string; readonly [field: string]: unknown } | undefined,
  options: UrlPolicyOptions = {},
  isIframeRedirectionEnabled = false,
) => resolveNextAction(payload && readNextAction(payload), options, { isIframeRedirectionEnabled });

const ddc = (data: unknown) => ({ type: "invoke_ddc", ddc_data: data });

describe("resolveNextAction", () => {
  it("navigates to the normalized redirect_to_url", () => {
    expect(
      resolve({ type: "redirect_to_url", redirect_to_url: "HTTPS://Bank.test/a b" }, {}),
    ).toEqual({
      kind: "navigate",
      type: "redirect_to_url",
      url: "https://bank.test/a%20b",
      target: "page",
    });
  });

  it("treats a missing next_action as unsupported", () => {
    expect(resolve(undefined, {})).toEqual({ kind: "unsupported", type: "unknown" });
  });

  it.each(["display_voucher_information", "some_future_type"])(
    "treats %s as unsupported",
    (type) => {
      expect(resolve({ type }, {})).toEqual({ kind: "unsupported", type });
    },
  );

  it("does not resolve inherited object keys as types", () => {
    expect(resolve({ type: "constructor" }, {})).toEqual({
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
    expect(resolve(payload, {}).kind).toBe("invalid");
  });

  it("rejects a URL the policy refuses, with the reason", () => {
    expect(resolve({ type: "redirect_to_url", redirect_to_url: "http://bank.test/" }, {})).toEqual({
      kind: "rejected",
      type: "redirect_to_url",
      context: "redirect_to_url",
      reason: "scheme",
    });
    expect(resolve(ddc({ iframe_url: "javascript:alert(1)" }), {})).toEqual({
      kind: "rejected",
      type: "invoke_ddc",
      context: "ddc",
      reason: "scheme",
    });
    expect(
      resolve(ddc({ iframe_url: "https://sdk.test/x" }), {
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
    expect(resolve(ddc({ iframe_url: "https://ddc.test/f", timeout_ms: requested }), {})).toEqual({
      kind: "ddc",
      url: "https://ddc.test/f",
      timeoutMs: expected,
    });
  });
});

const METHOD = {
  three_ds_method_data_submission: true,
  three_ds_method_data: "blob",
  three_ds_method_url: "https://acs.test/method",
};
const threeDs = (data: Record<string, unknown>) => ({
  type: "three_ds_invoke",
  three_ds_data: {
    three_ds_authentication_url: "https://api.test/auth",
    three_ds_authorize_url: "https://api.test/authorize",
    ...data,
  },
});

describe("redirect_to_url target", () => {
  const payload = { type: "redirect_to_url", redirect_to_url: "https://bank.test/a" };

  it("is a frame only when the merchant's flag is true", () => {
    expect(resolve(payload, {}, true)).toMatchObject({ kind: "navigate", target: "frame" });
    expect(resolve(payload, {}, false)).toMatchObject({ kind: "navigate", target: "page" });
  });

  it("never gives a frame and a page navigation the same identity", () => {
    const frame = resolve(payload, {}, true);
    const page = resolve(payload, {}, false);
    expect(planIdentity(frame)).not.toBe(planIdentity(page));
    expect(planIdentity(page)).toBe(planIdentity(resolve(payload, {}, false)));
  });
});

describe("redirect_inside_popup", () => {
  const popup = (url: string) => ({ type: "redirect_inside_popup", popup_url: url });

  it("always targets a frame, whatever the payment's flag says", () => {
    const expected = {
      kind: "navigate",
      type: "redirect_inside_popup",
      url: "https://bank.test/a",
      target: "frame",
    };
    expect(resolve(popup("https://bank.test/a"), {}, true)).toEqual(expected);
    expect(resolve(popup("https://bank.test/a"), {}, false)).toEqual(expected);
  });

  it("rejects a URL the policy refuses", () => {
    expect(resolve(popup("javascript:alert(1)"), {})).toEqual({
      kind: "rejected",
      type: "redirect_inside_popup",
      context: "redirect_inside_popup",
      reason: "scheme",
    });
  });
});

describe("three_ds_invoke resolver", () => {
  it("resolves the nested method layout with normalized URLs", () => {
    expect(resolve(threeDs({ three_ds_method_details: METHOD }))).toEqual({
      kind: "three_ds",
      authenticationUrl: "https://api.test/auth",
      authorizeUrl: "https://api.test/authorize",
      method: {
        url: "https://acs.test/method",
        fieldName: "threeDSMethodData",
        value: "blob",
        completion: "load",
      },
    });
  });

  it("resolves the flat layout and a message completion with a JWT field", () => {
    expect(
      resolve(
        threeDs({
          ...METHOD,
          three_ds_method_key: "JWT",
          consume_post_message_for_three_ds_method_completion: true,
        }),
      ),
    ).toMatchObject({ method: { fieldName: "JWT", completion: "message" } });
  });

  it("falls back to the default field name for an unknown key", () => {
    expect(
      resolve(threeDs({ three_ds_method_details: { ...METHOD, three_ds_method_key: "x y" } })),
    ).toMatchObject({ method: { fieldName: "threeDSMethodData" } });
  });

  it("has no method when there is no submission, URL or data", () => {
    expect(resolve(threeDs({}))).toMatchObject({ method: undefined });
    expect(
      resolve(
        threeDs({ three_ds_method_details: { ...METHOD, three_ds_method_data_submission: false } }),
      ),
    ).toMatchObject({ method: undefined });
  });

  it("identifies a step by authentication URL and method data", () => {
    const a = resolve(threeDs({ three_ds_method_details: METHOD }));
    const b = resolve(
      threeDs({ three_ds_method_details: { ...METHOD, three_ds_method_data: "other" } }),
    );
    expect(planIdentity(a)).not.toBe(planIdentity(b));
    expect(planIdentity(a)).toBe(
      planIdentity(resolve(threeDs({ three_ds_method_details: METHOD }))),
    );
  });

  it.each([
    ["authentication", { three_ds_authentication_url: "http://api.test/a" }],
    ["authorize", { three_ds_authorize_url: "javascript:alert(1)" }],
    [
      "method",
      { three_ds_method_details: { ...METHOD, three_ds_method_url: "http://acs.test/m" } },
    ],
  ])("rejects a %s URL the policy refuses", (label, data) => {
    expect(resolve(threeDs(data))).toMatchObject({ kind: "rejected", context: "three_ds" });
  });

  it("rejects the SDK origin", () => {
    expect(resolve(threeDs({}), { sdkOrigin: "https://api.test" })).toMatchObject({
      kind: "rejected",
      reason: "sdk_origin",
    });
  });

  it.each([
    [{ type: "three_ds_invoke" }],
    [{ type: "three_ds_invoke", three_ds_data: 5 }],
    [threeDs({ three_ds_authentication_url: undefined })],
  ])("flags a malformed payload %#", (payload) => {
    expect(resolve(payload).kind).toBe("invalid");
  });
});

describe("invoke_hidden_iframe resolver", () => {
  const hidden = (data: Record<string, unknown>) => ({
    type: "invoke_hidden_iframe",
    iframe_data: { ...METHOD, method_key: "JWT", ...data },
  });

  it("resolves the method with the load completion and the given key", () => {
    expect(resolve(hidden({}))).toEqual({
      kind: "hidden_iframe",
      method: {
        url: "https://acs.test/method",
        fieldName: "JWT",
        value: "blob",
        completion: "load",
      },
    });
  });

  it("has no method when the backend asks for none", () => {
    expect(resolve(hidden({ three_ds_method_data_submission: false }))).toEqual({
      kind: "hidden_iframe",
      method: undefined,
    });
  });

  it("rejects a method URL the policy refuses and flags a missing iframe_data", () => {
    expect(resolve(hidden({ three_ds_method_url: "http://acs.test/m" }))).toMatchObject({
      kind: "rejected",
      context: "hidden_iframe",
    });
    expect(resolve({ type: "invoke_hidden_iframe" }).kind).toBe("invalid");
  });
});
