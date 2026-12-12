// Visibility, prefill and implicit validation (doc 24 section 6). Produces the engine-internal CompiledForm.
// SECURITY: prefill values stay Sensitive here; they are revealed only by validate.ts helpers.
import type { Sensitive } from "../lib/index.js";
import type { FieldSpec } from "./merge.js";
import {
  defaultRules,
  EMAIL_INPUT_ID,
  groupOf,
  isRootEmailTarget,
  toInputSpecs,
  type InputSpec,
} from "./semantics.js";
import type {
  CompiledForm,
  FieldId,
  FieldTarget,
  FormDiagnostics,
  FormField,
  FormSchema,
  PrefillSource,
  RuleRef,
} from "./types.js";
import { isBlank, lookupValue, normalizeValue, sealValues, validateValue } from "./validate.js";

export interface PlanInput {
  /** Merged specs (see `mergeFieldSpecs`). */
  readonly specs: readonly FieldSpec[];
  readonly paymentMethodType: string;
  readonly requiresSecureCardFields: boolean;
  readonly prefill: PrefillSource;
  /** Typed values by field id; decides `missing` only. */
  readonly values?: Sensitive<Readonly<Record<FieldId, string>>> | undefined;
  readonly dependsOnCountry?: FieldId | undefined;
  /** Counts from CAC evaluation and decode; the plan adds `optionsConflicts`. */
  readonly diagnostics: FormDiagnostics;
  readonly optionsConflicts?: number | undefined;
  /** Reserved for the later address policy; not read in step 1. */
  readonly forceBillingAddress?: boolean | undefined;
}

interface Planned {
  readonly input: InputSpec;
  readonly field: FormField;
  readonly implicit: Sensitive<string> | undefined;
  readonly rendersPrefilled: boolean;
}

/**
 * Order: excluded kinds never arrive; a valid prefilled value hides the field unless it renders when prefilled; any
 * visible member shows its atomic group (prefilled members become defaults for a later UI, not implicit values); a
 * prefilled value that fails the field rules counts as missing and shows the field.
 */
export function planForm(input: PlanInput): CompiledForm {
  const planned = toInputSpecs(input.specs).flatMap((spec) => planField(spec, input.prefill));

  const visibleGroups = new Set<string>();
  const hidden = (p: Planned): boolean => p.implicit !== undefined && !p.rendersPrefilled;
  for (const p of planned) {
    const group = groupOf(p.field.id);
    if (group !== undefined && !hidden(p)) visibleGroups.add(group);
  }

  const visible: Planned[] = [];
  const implicit: (readonly [FieldId, Sensitive<string>])[] = [];
  const targets = new Map<FieldId, readonly FieldTarget[]>();
  for (const p of planned) {
    const group = groupOf(p.field.id);
    targets.set(p.field.id, writableTargets(p.input, input.prefill));
    if (
      p.implicit !== undefined &&
      hidden(p) &&
      !(group !== undefined && visibleGroups.has(group))
    ) {
      implicit.push([p.field.id, p.implicit]);
    } else {
      visible.push(p);
    }
  }

  visible.sort((a, b) => a.input.order - b.input.order);
  const missing = visible
    .filter((p) => p.field.required && isBlank(lookupValue(input.values, p.field.id)))
    .map((p) => p.field.id);

  const schema: FormSchema = {
    version: 1,
    paymentMethodType: input.paymentMethodType,
    requiresSecureCardFields: input.requiresSecureCardFields,
    ...(input.dependsOnCountry !== undefined && visible.some((p) => p.field.kind === "state")
      ? { dependsOnCountry: input.dependsOnCountry }
      : {}),
    fields: visible.map((p) => p.field),
  };
  return {
    schema,
    implicit: sealValues(implicit),
    missing,
    targets,
    diagnostics: {
      ...input.diagnostics,
      optionsConflicts: input.diagnostics.optionsConflicts + (input.optionsConflicts ?? 0),
    },
  };
}

function planField(spec: InputSpec, prefill: PrefillSource): readonly Planned[] {
  if (writableTargets(spec, prefill).length === 0) return [];
  const field = toField(spec);
  let candidate: Sensitive<string> | undefined;
  // The root email can be prefilled even when decode no longer offers its write target (fan-out prefill, C13).
  const paths = spec.members.map((m) => m.prefillFrom);
  if (spec.id === EMAIL_INPUT_ID) paths.push("email");
  for (const path of paths) {
    if (path === undefined) continue;
    const value = prefill.get(path);
    if (value !== undefined && !isBlank(value)) {
      candidate = normalizeValue(spec.kind, value);
      break;
    }
  }
  // A prefilled value that fails the field rules is treated as missing (C12): no implicit value.
  const usable =
    candidate !== undefined && validateValue(field, candidate) === undefined
      ? candidate
      : undefined;
  return [{ input: spec, field, implicit: usable, rendersPrefilled: spec.renderWhenPrefilled }];
}

// Root `email` is written only when the intent has none; a prefilled root email is never overwritten (C11).
function writableTargets(spec: InputSpec, prefill: PrefillSource): readonly FieldTarget[] {
  return spec.members
    .map((m) => m.target)
    .filter((t) => !(isRootEmailTarget(t) && prefill.has("email")));
}

function toField(spec: InputSpec): FormField {
  const maxLength = spec.maxLength;
  const seen = new Set<string>();
  const rules: RuleRef[] = [];
  const push = (rule: RuleRef): void => {
    if (seen.has(rule.rule)) return;
    seen.add(rule.rule);
    rules.push(rule);
  };
  push({ rule: "required" });
  push({ rule: "max_length", value: maxLength });
  for (const rule of [...spec.rules, ...defaultRules(spec.kind)]) push(rule);
  const composes = spec.members.map((m) => m.id).filter((id) => id !== spec.id);
  const group = groupOf(spec.id);
  return {
    id: spec.id,
    kind: spec.kind,
    required: true,
    label: spec.label,
    ...(spec.placeholder !== undefined ? { placeholder: spec.placeholder } : {}),
    ...(spec.options !== undefined && spec.options.length > 0
      ? { options: spec.options.map((value) => ({ value })) }
      : {}),
    ...(spec.autocomplete !== undefined ? { autocomplete: spec.autocomplete } : {}),
    maxLength,
    rules,
    ...(composes.length > 0 ? { composes } : {}),
    ...(group !== undefined ? { group } : {}),
  };
}
