// Tests for validateCardholderName.
import { describe, expect, it } from "vitest";

import { validateCardholderName } from "./card-holder-name.js";

describe("validateCardholderName", () => {
  it.each([
    ["Jane Doe", "Jane Doe"],
    ["  Jane Doe  ", "Jane Doe"],
    ["J", "J"],
    ["Zoë O'Neil-Smith", "Zoë O'Neil-Smith"],
    ["a".repeat(100), "a".repeat(100)],
  ])("accepts %j and returns it trimmed", (input, trimmed) => {
    expect(validateCardholderName(input)).toEqual({ ok: true, value: trimmed });
  });

  it.each(["", "   ", "\t"])("rejects %j as field_required", (input) => {
    expect(validateCardholderName(input)).toEqual({ ok: false, error: "field_required" });
  });

  it.each(["4242424242424242", "12 34", "a".repeat(101)])(
    "rejects %j as field_invalid",
    (input) => {
      expect(validateCardholderName(input)).toEqual({ ok: false, error: "field_invalid" });
    },
  );

  it("accepts a name that has digits among letters", () => {
    expect(validateCardholderName("Jane 2nd")).toMatchObject({ ok: true });
  });
});
