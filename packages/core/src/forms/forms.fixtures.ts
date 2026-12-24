// Shared builders for the merge, semantics, plan, patch and validate tests.
import { markSensitive, type Sensitive } from "../lib/brand.js";
import type { SealedValues } from "./sealed.js";
import type { FieldSpec, FormDiagnostics, PrefillSource } from "./form-contracts.js";

export function spec(id: string, patch: Partial<FieldSpec> = {}): FieldSpec {
  const path =
    id === "billing.email" || id.startsWith("billing.")
      ? ["payment_method_data", ...id.split(".")]
      : id.split(".");
  return {
    id,
    kind: "text",
    target: { path },
    prefillFrom: id,
    order: 100,
    shouldRenderWhenPrefilled: false,
    rules: [{ rule: "required" }, { rule: "max_length", value: 255 }],
    maxLength: 255,
    label: { text: id },
    ...patch,
  };
}

export function prefillOf(values: Readonly<Record<string, string>>): PrefillSource {
  return {
    get: (path) => {
      const value = Object.hasOwn(values, path) ? values[path] : undefined;
      return value === undefined ? undefined : markSensitive(value);
    },
    has: (path) => Object.hasOwn(values, path),
  };
}

export function sensitiveRecord(
  values: Readonly<Record<string, string>>,
): Sensitive<Readonly<Record<string, string>>> {
  return markSensitive(values);
}

export const ZERO_DIAGNOSTICS: FormDiagnostics = {
  rejectedTargets: 0,
  droppedRegexes: 0,
  optionsConflicts: 0,
  providerCounts: {},
};

/** Test-only: reveals a sealed holder as a plain record. */
export function revealAll(sealed: SealedValues): Record<string, string> {
  return Object.fromEntries(sealed.ids().map((id) => [id, sealed.reveal(id) ?? ""]));
}
