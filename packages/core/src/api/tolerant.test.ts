// Tests for readEnum and reportSchemaMismatch.
import { describe, expect, it } from "vitest";
import * as z from "zod";

import { type ContractIssue, readEnum, reportSchemaMismatch } from "./tolerant.js";

describe("readEnum", () => {
  it("returns a known value without reporting", () => {
    const issues: ContractIssue[] = [];
    const value = readEnum("b", ["a", "b"], {
      location: "loc",
      fallback: undefined,
      report: (issue) => issues.push(issue),
    });
    expect(value).toBe("b");
    expect(issues).toEqual([]);
  });

  it("falls back on an unknown value and reports it", () => {
    const issues: ContractIssue[] = [];
    const value = readEnum("new_thing", ["a", "b"], {
      location: "intent_data.status",
      fallback: "a",
      report: (issue) => issues.push(issue),
    });
    expect(value).toBe("a");
    expect(issues).toEqual([
      { kind: "unknown_value", location: "intent_data.status", value: "new_thing" },
    ]);
  });
});

describe("the reported path", () => {
  const reported = (error: z.core.$ZodError): ContractIssue[] => {
    const issues: ContractIssue[] = [];
    reportSchemaMismatch((issue) => issues.push(issue), "pollStatus", error);
    return issues;
  };

  it("joins the first issue path with dots", () => {
    const parsed = z.object({ a: z.object({ b: z.string() }) }).safeParse({ a: { b: 1 } });
    if (parsed.success) throw new Error("expected a parse failure");
    expect(reported(parsed.error)).toEqual([
      { kind: "schema_mismatch", endpoint: "pollStatus", path: "a.b" },
    ]);
  });

  it("is empty for a top-level issue", () => {
    const parsed = z.string().safeParse(1);
    if (parsed.success) throw new Error("expected a parse failure");
    expect(reported(parsed.error)).toEqual([
      { kind: "schema_mismatch", endpoint: "pollStatus", path: "" },
    ]);
  });
});

describe("reportSchemaMismatch", () => {
  it("reports the endpoint and the failing path only", () => {
    const parsed = z.object({ a: z.string() }).safeParse({ a: "secret-value".length });
    if (parsed.success) throw new Error("expected a parse failure");
    const issues: ContractIssue[] = [];
    reportSchemaMismatch((issue) => issues.push(issue), "pollStatus", parsed.error);
    expect(issues).toEqual([{ kind: "schema_mismatch", endpoint: "pollStatus", path: "a" }]);
  });

  it("prepends the path prefix", () => {
    const parsed = z.object({ a: z.string() }).safeParse({});
    if (parsed.success) throw new Error("expected a parse failure");
    const issues: ContractIssue[] = [];
    reportSchemaMismatch((issue) => issues.push(issue), "paymentMethodList", parsed.error, "x[].");
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "paymentMethodList", path: "x[].a" },
    ]);
  });
});
