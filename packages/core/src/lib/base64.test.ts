// Tests for decodeBase64Ascii and encodeBase64Utf8.
import { describe, expect, it } from "vitest";

import { decodeBase64Ascii, encodeBase64Utf8 } from "./base64.js";

describe("decodeBase64Ascii", () => {
  it("decodes standard base64", () => {
    expect(decodeBase64Ascii("aGVsbG8=")).toBe("hello");
  });

  it("decodes without padding", () => {
    expect(decodeBase64Ascii("aGVsbG8")).toBe("hello");
  });

  it("decodes URL-safe base64", () => {
    expect(decodeBase64Ascii("fj8-")).toBe("~?>");
    expect(decodeBase64Ascii("Pz8_")).toBe("???");
  });

  it("decodes the empty string", () => {
    expect(decodeBase64Ascii("")).toBe("");
  });

  it("rejects characters outside the alphabet", () => {
    expect(decodeBase64Ascii("aGV%bG8=")).toBeUndefined();
  });

  it("rejects an impossible length", () => {
    expect(decodeBase64Ascii("aGVsb")).toBeUndefined();
  });

  it("rejects bytes outside ASCII", () => {
    expect(decodeBase64Ascii("w6k=")).toBeUndefined();
  });
});

describe("encodeBase64Utf8", () => {
  it("encodes with every padding length", () => {
    expect(encodeBase64Utf8("")).toBe("");
    expect(encodeBase64Utf8("f")).toBe("Zg==");
    expect(encodeBase64Utf8("fo")).toBe("Zm8=");
    expect(encodeBase64Utf8("foo")).toBe("Zm9v");
    expect(encodeBase64Utf8('{"version":"EC_v1"}')).toBe("eyJ2ZXJzaW9uIjoiRUNfdjEifQ==");
  });

  it("encodes the UTF-8 bytes of non-ASCII text", () => {
    expect(encodeBase64Utf8("é")).toBe("w6k=");
    expect(encodeBase64Utf8("€")).toBe("4oKs");
    expect(encodeBase64Utf8("a😀b")).toBe("YfCfmIBi");
    expect(encodeBase64Utf8("Ωmega")).toBe("zqltZWdh");
  });

  it("replaces a lone surrogate with U+FFFD", () => {
    expect(encodeBase64Utf8("\ud800")).toBe("77+9");
  });
});
