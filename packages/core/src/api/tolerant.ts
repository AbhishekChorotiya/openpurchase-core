// Helpers for tolerant reading: unknown enum values fall back and get reported.
import type * as z from "zod/mini";

import { isOneOf } from "../lib/narrow.js";

// SECURITY: never carries the actual value.
export type ContractIssue =
  | { readonly kind: "schema_mismatch"; readonly endpoint: string; readonly path: string }
  | { readonly kind: "unknown_value"; readonly location: string; readonly value: string };

export type ContractReporter = (issue: ContractIssue) => void;

// Unknown values return `fallback` and are reported as contract.unknown_value.
export function readEnum<Value extends string, Fallback>(
  value: string,
  known: readonly Value[],
  {
    location,
    fallback,
    report,
  }: { location: string; fallback: Fallback; report: ContractReporter },
): Value | Fallback {
  if (isOneOf(known, value)) return value;
  report({ kind: "unknown_value", location, value });
  return fallback;
}

// SECURITY: path only (e.g. intent_data.amount), never the value.
export function issuePath(error: z.core.$ZodError): string {
  return error.issues[0]?.path.join(".") ?? "";
}

// Reports a response that failed its schema; `pathPrefix` prepends where the failing value sits.
export function reportSchemaMismatch(
  report: ContractReporter,
  endpoint: string,
  error: z.core.$ZodError,
  pathPrefix = "",
): void {
  report({ kind: "schema_mismatch", endpoint, path: `${pathPrefix}${issuePath(error)}` });
}
