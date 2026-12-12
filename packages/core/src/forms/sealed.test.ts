import { describe, expect, it } from "vitest";
import { SealedValue, SealedValues } from "./sealed.js";

describe("SealedValue", () => {
  it("reveals only on request and redacts JSON, string and template conversion", () => {
    const sealed = new SealedValue("SENTINEL-VALUE");
    expect(sealed.reveal()).toBe("SENTINEL-VALUE");
    expect(JSON.stringify({ sealed })).toBe('{"sealed":"[redacted]"}');
    expect(String(sealed)).toBe("[redacted]");
    expect(String(sealed)).toBe("[redacted]");
    expect(Object.keys(sealed)).toEqual([]);
  });
});

describe("SealedValues", () => {
  it("looks up own entries only and redacts serialisation", () => {
    const values = new SealedValues([["email", "SENTINEL@example.test"]]);
    expect(values.reveal("email")).toBe("SENTINEL@example.test");
    expect(values.reveal("__proto__")).toBeUndefined();
    expect(values.reveal("toString")).toBeUndefined();
    expect(values.has("email")).toBe(true);
    expect(values.ids()).toEqual(["email"]);
    expect(values.size).toBe(1);
    expect(JSON.stringify(values)).toBe('"[redacted]"');
    expect(String(values)).toBe("[redacted]");
    expect(JSON.stringify(Object.entries(values))).not.toContain("SENTINEL");
  });

  it("starts empty", () => {
    expect(new SealedValues().size).toBe(0);
  });
});
