// Field value rules (doc 24 section 8). One of the two places that reveal Sensitive values (the other is patch.ts).
// SECURITY: errors carry the field id, a code and a rule id only; never the value or a pattern.
import { markSensitive, revealSensitive, type Sensitive } from "../lib/index.js";
import type { FieldId, FieldKind, FormError, FormField, FormSchema, RuleRef } from "./types.js";

const MAX_PATTERN_LENGTH = 512;
const EMAIL_MAX_LENGTH = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PHONE_SEPARATORS = /[\s\-().]/gu;
const PHONE_DIGITS = /^\+?\d{6,15}$/u;
const NAME_MAX_LENGTH = 255;

/** Trim; country codes are uppercased (the backend enum is uppercase). */
export function normalizeValue(kind: FieldKind, value: Sensitive<string>): Sensitive<string> {
  const trimmed = revealSensitive(value).trim();
  return markSensitive(kind === "country" ? trimmed.toUpperCase() : trimmed);
}

export function isBlank(value: Sensitive<string> | undefined): boolean {
  return value === undefined || revealSensitive(value).trim().length === 0;
}

/** Own-property lookup in a sensitive record (never reads `__proto__` or inherited keys). */
export function lookupValue(
  values: Sensitive<Readonly<Record<FieldId, string>>> | undefined,
  id: FieldId,
): Sensitive<string> | undefined {
  if (values === undefined) return undefined;
  const record = revealSensitive(values);
  const value = Object.hasOwn(record, id) ? record[id] : undefined;
  return value === undefined ? undefined : markSensitive(value);
}

/** Seals entries into one sensitive record without a prototype chain. */
export function sealValues(
  entries: readonly (readonly [FieldId, Sensitive<string>])[],
): Sensitive<Readonly<Record<FieldId, string>>> {
  const record = new Map(entries.map(([id, value]) => [id, revealSensitive(value)]));
  return markSensitive(Object.fromEntries(record));
}

function invalid(field: FieldId, rule: string): FormError {
  return { field, code: "field_invalid", rule };
}

/**
 * Checks one value against a field: required first, then max_length, then the other rules in order, then the option
 * list. Returns the first failure. A blank optional value passes.
 */
export function validateValue(
  field: FormField,
  raw: Sensitive<string> | undefined,
): FormError | undefined {
  if (raw === undefined || isBlank(raw)) {
    return field.required
      ? { field: field.id, code: "field_required", rule: "required" }
      : undefined;
  }
  const value = revealSensitive(normalizeValue(field.kind, raw));
  if (field.maxLength !== undefined && value.length > field.maxLength) {
    return invalid(field.id, "max_length");
  }
  for (const rule of field.rules) {
    if (rule.rule === "required") continue;
    if (!passes(rule, value)) return invalid(field.id, rule.rule);
  }
  if (field.options !== undefined && field.options.length > 0) {
    if (!field.options.some((o) => o.value === value)) return invalid(field.id, "options");
  }
  return undefined;
}

function passes(rule: RuleRef, value: string): boolean {
  switch (rule.rule) {
    case "email":
      return value.length <= EMAIL_MAX_LENGTH && EMAIL_SHAPE.test(value);
    case "phone":
      return PHONE_DIGITS.test(value.replace(PHONE_SEPARATORS, ""));
    case "name":
      return value.length <= NAME_MAX_LENGTH && !/^\d+$/u.test(value);
    case "regex":
      return matchesPattern(rule.pattern, value);
    case "max_length":
      return value.length <= rule.value;
    case "required":
      return true;
  }
}

// A pattern that cannot compile is skipped: decode already dropped and counted bad patterns (guard in decode/rules).
function matchesPattern(pattern: string, value: string): boolean {
  if (pattern.length > MAX_PATTERN_LENGTH) return true;
  try {
    return new RegExp(pattern, "u").test(value);
  } catch {
    return true;
  }
}

/** Validates typed values against the visible fields, in schema order. Never includes values in the result. */
export function validateForm(
  schema: FormSchema,
  values: Sensitive<Readonly<Record<FieldId, string>>>,
): readonly FormError[] {
  const errors: FormError[] = [];
  for (const field of schema.fields) {
    const error = validateValue(field, lookupValue(values, field.id));
    if (error) errors.push(error);
  }
  return errors;
}
