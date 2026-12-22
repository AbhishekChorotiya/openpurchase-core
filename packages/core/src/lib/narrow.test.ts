// Tests for the narrowing helpers.
import { describe, expect, it } from "vitest";

import { assertKeys, isOneOf, isRecord, ownProperty, recordFromKeys, typedKeys } from "./narrow.js";

describe("isOneOf", () => {
  const list = ["a", "b"] as const;

  it("accepts a listed value and rejects any other", () => {
    expect(isOneOf(list, "a")).toBe(true);
    expect(isOneOf(list, "c")).toBe(false);
    expect(isOneOf(list, "toString")).toBe(false);
  });
});

describe("isRecord", () => {
  it("accepts objects, not arrays, null or primitives", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord("text")).toBe(false);
    expect(isRecord(undefined)).toBe(false);
  });
});

describe("ownProperty", () => {
  it("reads an own property and never an inherited one", () => {
    expect(ownProperty({ one: 1 }, "one")).toBe(1);
    expect(ownProperty({}, "missing")).toBe(undefined);
    expect(ownProperty({}, "constructor")).toBe(undefined);
  });
});

describe("typedKeys", () => {
  it("lists the own keys of an object", () => {
    expect(typedKeys({ one: 1, two: 2 })).toEqual(["one", "two"]);
  });
});

describe("recordFromKeys", () => {
  it("builds the record when every key has an entry", () => {
    expect(
      recordFromKeys(
        ["a", "b"],
        [
          ["a", 1],
          ["b", 2],
        ],
      ),
    ).toEqual({ a: 1, b: 2 });
  });

  it("throws naming the keys without an entry", () => {
    expect(() => recordFromKeys(["a", "b", "c"], [["a", 1]])).toThrow("Missing keys: b, c");
  });
});

describe("assertKeys", () => {
  it("passes a complete record", () => {
    expect(() => {
      assertKeys({ a: 1 }, ["a"]);
    }).not.toThrow();
  });
});
