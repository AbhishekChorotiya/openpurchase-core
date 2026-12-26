// Tests for readNextAction: the SDK union for each handled type, and what is unsupported or invalid.
import { describe, expect, it } from "vitest";

import { readNextAction } from "./next-action.js";

describe("readNextAction", () => {
  it("reads a redirect", () => {
    expect(
      readNextAction({ type: "redirect_to_url", redirect_to_url: "https://bank.test/" }),
    ).toEqual({ kind: "redirect", url: "https://bank.test/" });
  });

  it("reads a redirect the backend wants in a frame", () => {
    expect(
      readNextAction({
        type: "redirect_inside_popup",
        popup_url: "https://bank.test/",
        redirect_response_url: "https://api.test/response",
      }),
    ).toEqual({ kind: "framedRedirect", url: "https://bank.test/" });
  });

  it.each([
    [
      { iframe_url: "https://ddc.test/f" },
      { kind: "deviceDataCollection", iframeUrl: "https://ddc.test/f" },
    ],
    [
      { iframe_url: "https://ddc.test/f", timeout_ms: 4000 },
      { kind: "deviceDataCollection", iframeUrl: "https://ddc.test/f", timeoutMs: 4000 },
    ],
    [
      { iframe_url: "https://ddc.test/f", timeout_ms: -1 },
      { kind: "deviceDataCollection", iframeUrl: "https://ddc.test/f" },
    ],
    [
      { iframe_url: "https://ddc.test/f", timeout_ms: "5000" },
      { kind: "deviceDataCollection", iframeUrl: "https://ddc.test/f" },
    ],
  ])("reads device data collection %#", (data, expected) => {
    expect(readNextAction({ type: "invoke_ddc", ddc_data: data })).toEqual(expected);
  });

  it("reads 3DS and hidden iframe invokes", () => {
    expect(
      readNextAction({
        type: "three_ds_invoke",
        three_ds_data: { three_ds_authentication_url: "https://api.test/auth" },
      }),
    ).toEqual({ kind: "threeDs", invoke: { authenticationUrl: "https://api.test/auth" } });
    expect(readNextAction({ type: "invoke_hidden_iframe", iframe_data: {} })).toEqual({
      kind: "hiddenIframe",
      invoke: {},
    });
  });

  it.each(["display_voucher_information", "some_future_type", "constructor"])(
    "keeps %s as unsupported",
    (type) => {
      expect(readNextAction({ type })).toEqual({ kind: "unsupported", type });
    },
  );

  it.each([
    [{ type: "redirect_to_url", redirect_to_url: 5 }],
    [{ type: "redirect_inside_popup", redirect_response_url: "https://api.test/response" }],
    [{ type: "invoke_ddc", ddc_data: "x" }],
    [{ type: "three_ds_invoke", three_ds_data: 5 }],
    [{ type: "invoke_hidden_iframe" }],
  ])("flags a malformed payload %#", (wire) => {
    expect(readNextAction(wire)).toEqual({ kind: "invalid", type: wire.type });
  });
});
