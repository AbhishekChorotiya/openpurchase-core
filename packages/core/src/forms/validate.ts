// Field value rules (doc 24 section 8). One of the two places that reveal Sensitive values (the other is patch.ts).
// SECURITY: errors carry the field id, a code and a rule id only; never the value or a pattern.
import { markSensitive, revealSensitive, type Sensitive } from "../lib/brand.js";
import { compileSafeRegex } from "./regex-guard.js";
import type { SealedValues } from "./sealed.js";
import type {
  PlannedFieldId,
  FieldKind,
  FormError,
  PlannedField,
  RuleRef,
} from "./form-contracts.js";

export type { FormError };

/** The part of a field that validation reads: the engine's field and the public one both fit. */
export type ValidatableField = Pick<
  PlannedField,
  "id" | "kind" | "required" | "maxLength" | "rules" | "options"
>;

const EMAIL_MAX_LENGTH = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PHONE_SEPARATORS = /[\s\-().]/gu;
const PHONE_DIGITS = /^\+?\d{6,15}$/u;
const NAME_MAX_LENGTH = 255;

const DOB_DAY_FIRST = /^(\d{2})-(\d{2})-(\d{4})$/u;
const DOB_ISO = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** A real calendar date typed as `dd-MM-yyyy` (the config's input format) or `yyyy-MM-dd`; the ISO form, or undefined. */
function toIsoDate(value: string): string | undefined {
  const dayFirst = DOB_DAY_FIRST.exec(value);
  const iso = DOB_ISO.exec(value);
  const [year, month, day] = dayFirst
    ? [dayFirst[3], dayFirst[2], dayFirst[1]]
    : [iso?.[1], iso?.[2], iso?.[3]];
  if (year === undefined || month === undefined || day === undefined) return undefined;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const isReal =
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day);
  return isReal ? `${year}-${month}-${day}` : undefined;
}

/** Trim; country codes are uppercased (the backend enum is uppercase); a valid date of birth is written as ISO. */
export function normalizeValue(kind: FieldKind, value: Sensitive<string>): Sensitive<string> {
  const trimmed = revealSensitive(value).trim();
  if (kind === "date_of_birth") return markSensitive(toIsoDate(trimmed) ?? trimmed);
  return markSensitive(kind === "country" ? trimmed.toUpperCase() : trimmed);
}

export function isBlank(value: Sensitive<string> | undefined): boolean {
  return value === undefined || revealSensitive(value).trim().length === 0;
}

/** Own-property lookup in a sensitive record (never reads `__proto__` or inherited keys). */
export function lookupValue(
  values: Sensitive<Readonly<Record<PlannedFieldId, string>>> | undefined,
  id: PlannedFieldId,
): Sensitive<string> | undefined {
  if (values === undefined) return undefined;
  const record = revealSensitive(values);
  const value = Object.hasOwn(record, id) ? record[id] : undefined;
  return value === undefined ? undefined : markSensitive(value);
}

function invalid(field: PlannedFieldId, rule: string): FormError {
  return { field, code: "field_invalid", rule };
}

/**
 * Checks one value against a field: required first, then max_length, then the other rules in order, then the option
 * list. Returns the first failure. A blank optional value passes.
 */
export function validateValue(
  field: ValidatableField,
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
    case "date_of_birth":
      return toIsoDate(value) !== undefined;
    case "regex":
      return matchesPattern(rule.pattern, value);
    case "max_length":
      return value.length <= rule.value;
    case "required":
      return true;
  }
}

// A pattern the guard refuses or that cannot compile is skipped: plan already dropped and counted such patterns.
function matchesPattern(pattern: string, value: string): boolean {
  return compileSafeRegex(pattern)?.test(value) ?? true;
}

/**
 * Validates typed values against the visible fields, in schema order. A blank typed value with a default (a prefilled
 * value that is shown) counts as filled: the default satisfies `required` only and no other rule is applied to it, so
 * an error never reveals that a default exists and is invalid. A field in `cleared` (the customer emptied it) has no default to fall back on. Never includes values in the result.
 */
export function validateForm(
  schema: { readonly fields: readonly ValidatableField[] },
  values: Sensitive<Readonly<Record<PlannedFieldId, string>>>,
  defaults?: SealedValues,
  cleared?: ReadonlySet<PlannedFieldId>,
): readonly FormError[] {
  const errors: FormError[] = [];
  for (const field of schema.fields) {
    const typed = lookupValue(values, field.id);
    if (
      isBlank(typed) &&
      defaults?.reveal(field.id) !== undefined &&
      cleared?.has(field.id) !== true
    )
      continue;
    const error = validateValue(field, typed);
    if (error) errors.push(error);
  }
  return errors;
}
