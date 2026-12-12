import { describe, expect, it } from "vitest";
import { compileSafeRegex, guardRegexRules, isSafeRegex } from "./regex-guard.js";
import type { RuleRef } from "./types.js";

describe("isSafeRegex", () => {
  it.each([
    "^\\d{5}$",
    "^[A-Za-z ]+$",
    "^[A-Za-z]+\\d+$",
    "^[a-z]+ [a-z]+$",
    "^(abc)+$",
    "^(?:abc)$",
    "^(a|b)$",
    "^\\+?\\d{6,15}$",
    "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$",
    "^[a-z]+(?<tail>-x)$",
    "^[a-z]+(\\.[^<>.]+)*$",
    "^([a-z]+\\.)+[a-z]{2,}$",
    "^\\u0041+\\x42+$",
  ])("accepts %s", (pattern) => {
    expect(isSafeRegex(pattern)).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["unbalanced", "("],
    ["too long", "a".repeat(513)],
    ["nested plus", "(a+)+$"],
    ["nested star", "(a*)*b"],
    ["nested counted", "(a+){2,}"],
    ["group of a counted quantifier", "^(\\d{3})+$"],
    ["optional group of a quantifier", "^(\\d+)?$"],
    ["alternation in a quantified group", "^(a|b)+$"],
    ["alternation in an optional group", "^(a|b)?$"],
    ["alternation in a counted group", "^(a|aa){2}$"],
    ["nested alternation in a quantified group", "^((a|b)c)+$"],
    ["backreference", "^(a)\\1$"],
    ["named backreference", "^(?<x>a)\\k<x>$"],
    ["lookahead", "^(?=a)a$"],
    ["negative lookahead", "^(?!a)b$"],
    ["lookbehind", "(?<=a)b"],
    ["negative lookbehind", "(?<!a)b"],
    ["adjacent same unbounded", "^a*a*$"],
    ["adjacent overlapping classes", "^\\d+[0-9]+$"],
    ["adjacent dot stars", "^.*.*$"],
    ["adjacent digit and word", "^\\d+\\w*$"],
    ["bad quantifier start", "*a"],
    ["delimiter that the class matches", "^[a-z]+(\\.[a-z.]+)*$"],
    ["delimiter body with a quantified delimiter", "^(\\.+[a-z]+)*$"],
    ["two quantified atoms in a group", "^(x+x+)+y$"],
    ["unicode escapes over the same class", "^\\u0041+\\x41+$"],
    ["alternation of overlapping words", "^(a|aa)+$"],
    ["delimiter body with a third atom", "^([a-z]+\\.[a-z]+)+$"],
  ])("refuses %s", (reason, pattern) => {
    expect(isSafeRegex(pattern), reason).toBe(false);
  });

  it("accepts the recorded email pattern", () => {
    // Copied from the recorded config (`dynamic_fields.billing.email._validation_regex_pattern`).
    const email =
      '^(([^<>()[\\]\\\\.,;:\\s@\\"]+(\\.[^<>()[\\]\\\\.,;:\\s@\\"]+)*)|(\\".+\\"))@((\\[[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}\\])|(([a-zA-Z\\-0-9]+\\.)+[a-zA-Z]{2,}))$';
    const compiled = compileSafeRegex(email);
    expect(compiled).toBeDefined();
    expect(compiled?.test("jane.doe@example.test")).toBe(true);
    expect(compiled?.test("jane@@example")).toBe(false);
  });

  it("is not tricked by escaped parentheses or classes", () => {
    expect(isSafeRegex("^\\(a+\\)+$")).toBe(true);
    expect(isSafeRegex("^[(a+]+$")).toBe(true);
  });
});

describe("compileSafeRegex", () => {
  it("compiles with the unicode flag when valid", () => {
    expect(compileSafeRegex("^\\d+$")?.flags).toBe("u");
  });

  it("retries without the unicode flag and keeps the guard", () => {
    const email = '^[a-zA-Z0-9\\"._%+\\-]+@[a-z]+$';
    const compiled = compileSafeRegex(email);
    expect(compiled).toBeDefined();
    expect(compiled?.flags).toBe("");
    expect(compiled?.test("a.b@c")).toBe(true);
    expect(compileSafeRegex("(a+)+\\-")).toBeUndefined();
  });

  it("refuses patterns that compile in neither mode", () => {
    expect(compileSafeRegex("[")).toBeUndefined();
  });
});

describe("guardRegexRules", () => {
  it("drops and counts unsafe patterns and keeps the other rules in order", () => {
    const rules: RuleRef[] = [
      { rule: "required" },
      { rule: "regex", pattern: "(a+)+$" },
      { rule: "regex", pattern: "^\\d+$" },
    ];
    const result = guardRegexRules(rules);
    expect(result.dropped).toBe(1);
    expect(result.rules).toEqual([rules[0], rules[2]]);
  });

  it("drops a backreference and a lookaround", () => {
    const rules: RuleRef[] = [
      { rule: "regex", pattern: "^(a)\\1$" },
      { rule: "regex", pattern: "^(?=a)a$" },
    ];
    expect(guardRegexRules(rules)).toEqual({ rules: [], dropped: 2 });
  });

  it("returns the same list when nothing is dropped", () => {
    const rules: RuleRef[] = [{ rule: "required" }];
    expect(guardRegexRules(rules).rules).toBe(rules);
  });
});
