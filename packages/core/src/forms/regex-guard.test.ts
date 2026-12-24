import { describe, expect, it } from "vitest";
import { compileSafeRegex, guardRegexRules, isSafeRegex } from "./regex-guard.js";
import type { RuleRef } from "./form-contracts.js";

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
    ".*",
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

  it("accepts the email pattern of the backend's config seed", () => {
    // Copied from `config/superposition_seed.toml`: the recorded pattern without the backslashes before `"`.
    const email =
      '^(([^<>()[\\]\\\\.,;:\\s@"]+(\\.[^<>()[\\]\\\\.,;:\\s@"]+)*)|(".+"))@((\\[[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}\\])|(([a-zA-Z\\-0-9]+\\.)+[a-zA-Z]{2,}))$';
    expect(compileSafeRegex(email)?.test("jane.doe@example.test")).toBe(true);
  });

  it("is not tricked by escaped parentheses or classes", () => {
    expect(isSafeRegex("^\\(a+\\)+$")).toBe(true);
    expect(isSafeRegex("^[(a+]+$")).toBe(true);
  });
});

// One row per thing the scan can read. Every pattern here is one JavaScript compiles (with or without `u`), so a refusal
// is the guard's own answer and not a syntax error.
const compiles = (pattern: string): boolean =>
  ["u", ""].some((flags) => {
    try {
      return new RegExp(pattern, flags) instanceof RegExp;
    } catch {
      return false;
    }
  });

describe("isSafeRegex, token by token", () => {
  it.each([
    ["plain characters", "abc"],
    ["a lone brace is a character", "^{$"],
    ["a brace that never closes is a character, so the group is not quantified", "^(x+){2$"],
    ["a brace without a lower bound is a character", "^a{,3}$"],
    ["a counted quantifier has an end, so two in a row are fine", "^\\d{1,3}\\d{1,3}$"],
    ["a lazy quantifier", "^(a)*?$"],
    ["a lazy quantified group of one atom", "^(a)+?$"],
    ["two runs over different characters", "^a+b+$"],
    ["two runs with a mandatory group between them", "^a+(-)a+$"],
    ["two runs in different alternatives", "^a+|a+$"],
    ["two runs with an anchor between them", "a+$a+"],
    ["an empty class", "^[]$"],
    ["a class with an escaped bracket", "^[\\]a]+$"],
    ["a character class of everything", "^[^]+$"],
    ["a hex and a unicode escape over different characters", "^\\x41+\\u0042+$"],
    ["a braced property escape", "^\\p{L}+\\d+$"],
    ["a named group", "^(?<word>[a-z]+)$"],
    ["a delimiter before the class", "^(-[a-z]+)*$"],
    ["a delimiter after the class", "^([a-z]+-)+$"],
    ["a run of a non-ASCII character after an ASCII run", "^a+é+$"],
    ["two runs that an ASCII character keeps apart", "^é+-é+$"],
    ["a delimiter group after a run it cannot continue", "^é+(-é)*$"],
    ["a word boundary between runs over different characters", "^a+\\b\\.+$"],
    ["a lone p escape without the u flag", "^\\p+\\-$"],
    ["ten optional atoms", `^${"a?".repeat(10)}$`],
    ["fifteen optional atoms, a match that stays short", `^${"a?".repeat(15)}$`],
    [
      "a phone number of optional and counted parts",
      "^\\+?\\d{1,3}[- .]?\\(?\\d{1,4}\\)?[- .]?\\d{1,4}[- .]?\\d{1,9}$",
    ],
    ["one pair of runs that trade, with four choices", "^\\S+\\.\\S+a?b?$"],
    // `\s` and these share no character, past ASCII too.
    ["words apart by white space", "^\\S+\\s+\\S+$"],
    ["letters apart by white space", "^\\p{L}+\\s+\\p{L}+$"],
    // A counted atom that starts and ends in one place each multiplies no choices, however wide its bounds.
    ["a counted atom up to the end", "^.{0,2048}$"],
    [
      "counted atoms around a character neither can match",
      "^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$",
    ],
    ["counted atoms around an escaped dot", "^[\\w.+-]{1,64}@[\\w-]{1,63}\\.[a-z]{2,63}$"],
    ["counted atoms around white space", "^[a-zA-Z]{1,30}\\s[a-zA-Z]{1,40}$"],
  ])("accepts %s: %s", (kind, pattern) => {
    expect(compiles(pattern), kind).toBe(true);
    expect(isSafeRegex(pattern), kind).toBe(true);
  });

  it.each([
    // The catastrophic shapes: a repetition that can split the same text in more than one way.
    ["a plus inside a plus", "^(a+)+$"],
    ["a star inside a star", "^(a*)*$"],
    ["a dot star inside a star", "^(.*)*$"],
    ["a plus inside a non-capturing group", "^(?:a+)+$"],
    ["a plus inside a named group", "^(?<n>a+)+$"],
    ["a quantified class inside a plus", "^([a-z]+)+$"],
    ["an open counted quantifier inside a plus", "^(a{1,})+$"],
    ["a quantified group one group further in", "^((a+))+$"],
    ["a quantified inner group under an outer plus", "^((x)*)*$"],
    ["a quantified atom before an optional delimiter", "^(\\d+-?)+$"],
    ["overlapping alternatives under a star", "^(a|a)*$"],
    ["an alternative that is a prefix of another under a plus", "^(a|b|ab)+$"],
    ["an empty alternative beside the delimiter shape", "^(-[a-z]|)+$"],

    // Two unbounded runs over the same characters, however the second one ends.
    ["two runs, then the end of the pattern", "a+a+"],
    ["two runs, then a plain character", "^a+a+b"],
    ["two runs, then an escape", "^a+a+\\d"],
    ["two runs, then a class", "^a+a+[b]"],
    ["two runs, then a group", "^a+a+(x)"],
    ["two runs, then an alternative", "^a+a+|b"],
    ["two runs that end a group", "^(a+a+)$"],
    ["two open counted runs", "^a{1,}a{1,}$"],
    ["two open counted runs of digits", "^\\d{2,}\\d+$"],
    ["two lazy runs", "^a+?a+$"],
    ["a run of a non-ASCII character and a dot", "^é+.+$"],

    // Group bodies that look like the delimiter shape and are not.
    ["a delimiter that is not ASCII", "^(é[a-z]+)+$"],
    ["a delimiter that is a character type", "^(\\d[a-z]+)+$"],
    ["a delimiter that is a bare brace", "^([a-z]+})+$"],
    ["a delimiter beside a quantified literal and no class", "^(-a+)+$"],
    ["a delimiter body with an anchor", "^(-$[a-z]+)*$"],
    ["a delimiter body with a nested group", "^(-(x)[a-z]+)*$"],

    // Escapes, classes and groups the scan must read to their end.
    ["a numbered backreference past the groups", "^\\9$"],
    ["a property escape that never closes", "^\\p{$"],
    ["a run of non-letters before digits", "^\\P{L}+\\d+$"],
    ["a run of letters before a letter run", "^\\p{L}+a+$"],
    ["a braced unicode escape over the same character", "^\\u{41}+A+$"],
    ["a group after an empty class", "[](a+)+]"],
    ["a group hidden in a braced escape and never closed", "^(\\p{)}$"],
    ["a group closed outside the braced escape that opened it", "\\p{(})(\\p{)}"],
    ["inline flags", "^(?i:a)$"],

    // Without the `u` flag a braced `\p`, `\P` or `\u` is a letter and then braces, which the groups and runs inside.
    ["a nested plus behind a p escape", "^\\p{(a+)+}$"],
    ["a nested plus behind a u escape", "^\\u{(a+)+$"],
    ["overlapping alternatives behind a P escape", "^[a-z]\\P{|(a|a)+$"],
    ["a nested plus behind a u escape, braces closed", "^\\u{(a+)+}$"],
    ["alternatives behind a P escape, braces closed", "^[a-z]\\P{|(a|a)+}$"],
    ["a counted letter p inside a plus", "^(\\p{2,})+$"],
    ["a counted letter u inside a plus", "^(\\u{2,})+$"],
    ["a control escape, which is read as two tokens", "^\\cJ+\\n+$"],
    ["a legacy octal escape", "^\\012+\\n+$"],
    ["a p escape in a class without the u flag", "^[\\p{L}]+b+\\-$"],
    ["a u escape in a class without the u flag", "^[\\u{61}]+a+\\-$"],

    // A run that takes a mandatory atom can end in more than one place, and segment after segment multiplies the ways.
    ["loose runs, segment after segment", `^${"[ax]*x[ax]a*,".repeat(39)}$`],

    // A counted atom that can start or end in more than one place multiplies its choices.
    ["a counted atom at any position", ".{0,2048}$"],
    ["a counted atom before one it can match", "^.{0,2048}x$"],
    ["a counted atom before an optional character", "^[a-z]{0,40}-?[a-z]{0,40}$"],
    ["a counted atom before a group", "^a{0,2000}(-)$"],
    ["a counted atom after a choice", "^(a|a)a{0,600}-$"],
    ["a counted atom after a run", "^a*a{0,300}-a*a{0,300}-$"],
    ["a counted atom in the second alternative", "^x$|a{0,2000}-$"],

    // Characters outside ASCII, which a sample of ASCII does not show.
    ["runs of one non-ASCII character", "^é*é*é*é*é*é*é*é*b$"],
    ["runs of a non-ASCII class and its character", "^[é]+é+$"],
    ["runs of a negated class and a non-ASCII character", "^[^a]*é*$"],
    ["runs of white space in two spellings", "^\\s*\\u00a0*$"],
    ["runs of one character outside the basic plane", "^😀*😀*b$"],
    ["a delimiter body whose class takes the delimiter outside ASCII", "^(\\é[^x]+)+\\-$"],

    // Runs that meet across a group boundary, an optional atom or a zero-width assertion.
    ["runs in neighbouring groups", "^(a*)(a*)(a*)(a*)b$"],
    ["a run before a group that starts with one", "^a*(?:a*-)$"],
    ["a run after a group that ends with one", "^(?:-a*)a*$"],
    ["runs around an optional atom", "^a*x?a*x?a*x?b$"],
    ["runs around an optional group", "^a*(x)?a*$"],
    ["runs around an empty alternative", "^a*(?:x|)a*$"],
    ["runs around a word boundary", "^a*\\ba*$"],
    ["two quantified groups over the same character", "^(a)+(a)+$"],
    ["a run and a quantified group over the same character", "^a*(a)*b$"],
    ["a quantified group and a run over the same character", "^(aa)*a*b$"],
    ["three runs that a shared character keeps apart", "^.*a.*a.*$"],
    ["two pairs of runs that a shared character keeps apart", "^[^@]+a[^@]+@[^#]+a[^#]+#$"],

    // Choices that multiply: each one can be taken in two ways or more.
    ["more choices than a short match allows", `^${"a?".repeat(16)}$`],
    ["many optional atoms before a long match", `^${"a?".repeat(11)}${"a".repeat(22)}$`],
    ["many optional atoms before a long counted atom", `^${"a?".repeat(11)}a{22}$`],
    ["many optional atoms before a long counted group", `^${"a?".repeat(11)}(abc){8}$`],
    ["many optional atoms tried at every position", `${"a?".repeat(11)}b$`],
    ["many alternations in a row", `^${"(?:a|a)".repeat(16)}b$`],
    ["wide counted quantifiers in a row", "^a{0,40}a{0,40}b$"],
    ["many choices beside a pair of runs that trade", "^\\w+a\\w+.{3,30}!$"],
    ["a pair of runs that trade, tried at every position", "\\S+\\.\\S+$"],
    ["an unanchored email with three runs", "[^\\s@]+@[^\\s@]+\\.[^\\s@]+"],
    ["a pair of runs that trade in one alternative of two", "^a|\\S+\\.\\S+$"],
  ])("refuses %s: %s", (kind, pattern) => {
    // Inline flags are not in every JavaScript the tests run on; every other row compiles.
    if (kind !== "inline flags") expect(compiles(pattern), kind).toBe(true);
    expect(isSafeRegex(pattern), kind).toBe(false);
  });

  it("reads a pattern in the mode it compiles in", () => {
    // Valid with `u`: a property escape is one atom. Invalid with `u` (`\\-`): the same text is a letter and braces.
    expect(compileSafeRegex("^\\p{L}+$")?.flags).toBe("u");
    expect(isSafeRegex("^\\p{L}+\\-$")).toBe(false);
  });

  it("takes a pattern of 512 characters and not one more", () => {
    expect(isSafeRegex("a".repeat(512))).toBe(true);
    expect(isSafeRegex("a".repeat(513))).toBe(false);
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
