// Tests for CVC validation.
import { describe, expect, it } from "vitest";

import { validateCvc } from "./card-cvc.js";

describe("validateCvc", () => {
  it("needs 3 digits for most brands", () => {
    expect(validateCvc("123", "visa")).toEqual({ ok: true, value: "123" });
    expect(validateCvc("12", "visa")).toEqual({ ok: false, error: "cvc_incomplete" });
    expect(validateCvc("1234", "visa")).toEqual({ ok: false, error: "cvc_invalid" });
  });

  it("needs 4 digits for Amex", () => {
    expect(validateCvc("1234", "amex").ok).toBe(true);
    expect(validateCvc("123", "amex")).toEqual({ ok: false, error: "cvc_incomplete" });
    expect(validateCvc("12345", "amex")).toEqual({ ok: false, error: "cvc_invalid" });
  });

  it("accepts 3 or 4 digits when the brand is unknown", () => {
    expect(validateCvc("123").ok).toBe(true);
    expect(validateCvc("1234").ok).toBe(true);
    expect(validateCvc("12")).toEqual({ ok: false, error: "cvc_incomplete" });
    expect(validateCvc("12345")).toEqual({ ok: false, error: "cvc_invalid" });
  });

  it("rejects empty and non-digit input", () => {
    expect(validateCvc("")).toEqual({ ok: false, error: "cvc_incomplete" });
    expect(validateCvc("12a")).toEqual({ ok: false, error: "cvc_invalid" });
  });
});
