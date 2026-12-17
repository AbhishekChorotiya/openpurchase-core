// Tests for the URL policy: schemes, credentials, caps, SDK origin and the DDC redirect-mode rule.
import { describe, expect, it } from "vitest";

import {
  checkBackendUrl,
  checkReturnUrl,
  hostnameOfOrigin,
  originOf,
  redirectModeHref,
} from "./url-policy.js";

const RETURN = "https://merchant.test/return?order=7";

describe("checkBackendUrl", () => {
  it("accepts https and returns the normalized URL", () => {
    const checked = checkBackendUrl("https://bank.test/3ds?x=1");
    expect(checked.ok && checked.url.href).toBe("https://bank.test/3ds?x=1");
  });

  it.each([
    ["http://bank.test/", "scheme"],
    ["javascript:alert(1)", "scheme"],
    ["data:text/html,hi", "scheme"],
    ["java\nscript:alert(1)", "scheme"],
    ["https://user:pw@bank.test/", "credentials"],
    ["https://user@bank.test/", "credentials"],
    ["not a url", "parse"],
    [`https://bank.test/${"a".repeat(8192)}`, "length"],
  ])("rejects %#: %s", (raw, reason) => {
    expect(checkBackendUrl(raw)).toEqual({ ok: false, reason });
  });

  it("accepts a long but in-cap URL", () => {
    expect(checkBackendUrl(`https://bank.test/${"a".repeat(4000)}`).ok).toBe(true);
  });

  it("allows local http only when canUseLocalHttp is set", () => {
    expect(checkBackendUrl("http://localhost:5252/x").ok).toBe(false);
    expect(checkBackendUrl("http://localhost:5252/x", { canUseLocalHttp: true }).ok).toBe(true);
    expect(checkBackendUrl("http://127.0.0.1/x", { canUseLocalHttp: true }).ok).toBe(true);
    expect(checkBackendUrl("http://evil.test/x", { canUseLocalHttp: true }).ok).toBe(false);
  });

  it("rejects the SDK origin", () => {
    expect(checkBackendUrl("https://sdk.test/a", { sdkOrigin: "https://sdk.test" })).toEqual({
      ok: false,
      reason: "sdk_origin",
    });
    expect(checkBackendUrl("https://other.test/a", { sdkOrigin: "https://sdk.test" }).ok).toBe(
      true,
    );
  });
});

describe("checkReturnUrl", () => {
  it("accepts https and local http", () => {
    expect(checkReturnUrl("https://merchant.test/r").ok).toBe(true);
    expect(checkReturnUrl("http://localhost:5252/").ok).toBe(true);
    expect(checkReturnUrl("http://127.0.0.1:3000/").ok).toBe(true);
  });

  it.each([
    ["http://merchant.test/", "scheme"],
    ["javascript:x", "scheme"],
    ["https://u:p@merchant.test/", "credentials"],
    [`https://merchant.test/${"a".repeat(2048)}`, "length"],
  ])("rejects %s", (raw, reason) => {
    expect(checkReturnUrl(raw)).toEqual({ ok: false, reason });
  });
});

describe("redirectModeHref", () => {
  it("accepts the returnUrl itself and with the three backend params", () => {
    expect(redirectModeHref(RETURN, RETURN)).toBe(RETURN);
    const withParams = `${RETURN}&payment_id=pay_1&status=succeeded&payment_intent_client_secret=s`;
    expect(redirectModeHref(withParams, RETURN)).toBe(withParams);
  });

  it.each([
    ["different origin", "https://evil.test/return?order=7"],
    ["different path", "https://merchant.test/other?order=7"],
    ["different fragment", `${RETURN}#x`],
    ["dropped returnUrl param", "https://merchant.test/return"],
    ["changed returnUrl param", "https://merchant.test/return?order=8"],
    ["extra unknown key", `${RETURN}&token=1`],
    ["duplicate allowed key", `${RETURN}&status=a&status=b`],
    ["allowed key colliding with the returnUrl's own", `${RETURN}&order=7`],
    ["javascript scheme", "javascript:alert(1)"],
    ["credentials", "https://u:p@merchant.test/return?order=7"],
    ["over the cap", `${RETURN}&status=${"a".repeat(4096)}`],
  ])("rejects %s", (label, raw) => {
    expect(redirectModeHref(raw, RETURN)).toBeUndefined();
  });

  it("requires every duplicate returnUrl pair to be present", () => {
    const dup = "https://merchant.test/return?a=1&a=1";
    expect(redirectModeHref(dup, dup)).toBe(dup);
    expect(redirectModeHref("https://merchant.test/return?a=1", dup)).toBeUndefined();
    expect(redirectModeHref(`${dup}&a=1`, dup)).toBeUndefined();
  });

  it("rejects everything without a valid returnUrl", () => {
    expect(redirectModeHref("javascript:x", "javascript:x")).toBeUndefined();
    expect(redirectModeHref(RETURN, undefined)).toBeUndefined();
  });

  it("accepts a local http returnUrl", () => {
    expect(redirectModeHref("http://localhost:5252/?payment_id=p", "http://localhost:5252/")).toBe(
      "http://localhost:5252/?payment_id=p",
    );
  });

  it("returns the normalized href, not the raw string", () => {
    expect(redirectModeHref("HTTPS://MERCHANT.test/return?order=7", RETURN)).toBe(RETURN);
  });
});

describe("originOf", () => {
  it("returns the origin of a URL and undefined for one that does not parse", () => {
    expect(originOf("https://api.test:8443/a/b?c=1")).toBe("https://api.test:8443");
    expect(originOf("nonsense")).toBeUndefined();
  });
});

describe("hostnameOfOrigin", () => {
  it.each([
    ["https://shop.merchant.test", "shop.merchant.test"],
    ["https://Shop.Merchant.TEST:8443/path?x=1", "shop.merchant.test"],
    ["http://localhost:5252", "localhost"],
    ["http://127.0.0.1:3000", "127.0.0.1"],
    ["https://bücher.example", "xn--bcher-kva.example"],
  ])("returns the hostname of %s", (raw, hostname) => {
    expect(hostnameOfOrigin(raw)).toBe(hostname);
  });

  it.each([
    "",
    "not a url",
    "javascript:alert(1)",
    "file:///tmp/x",
    "https://[::1]:8443",
    "https://-bad.example",
    "https://bad-.example",
    `https://${"a".repeat(64)}.example`,
    `https://${Array.from({ length: 64 }, () => "abcd").join(".")}`,
  ])("returns undefined for %j", (raw) => {
    expect(hostnameOfOrigin(raw)).toBeUndefined();
  });
});
