// Visibility, prefill and implicit validation (doc 24 section 6). Produces the engine-internal CompiledForm.
// SECURITY: prefill values stay Sensitive here; they are revealed only by validate.ts helpers.
import { revealSensitive, type Sensitive } from "../lib/brand.js";

import { SealedValues } from "./sealed.js";
import { isAllowedWritePath } from "./write-path.js";
import { guardRegexRules } from "./regex-guard.js";
import {
  defaultRules,
  EMAIL_INPUT_ID,
  groupOf,
  scopeOf,
  toInputSpecs,
  type InputSpec,
} from "./semantics.js";
import type {
  CompiledForm,
  PlannedFieldId,
  FieldKind,
  FieldSpec,
  FieldTarget,
  FormDiagnostics,
  PlannedField,
  CompiledFormSchema,
  PrefillSource,
  RuleRef,
} from "./types.js";
import { isBlank, lookupValue, normalizeValue, validateValue } from "./validate.js";

export interface PlanInput {
  /** Specs from a field-config provider. */
  readonly specs: readonly FieldSpec[];
  readonly paymentMethodType: string;
  readonly requiresCardFields: boolean;
  readonly prefill: PrefillSource;
  /** True when the intent already carries a root `email`: a root `email` target is then never written (C11). */
  readonly intentHasEmail: boolean;
  /** Typed values by field id; decides `missing` only. */
  readonly values?: Sensitive<Readonly<Record<PlannedFieldId, string>>> | undefined;
  /** Id of the country field; the schema carries it when the form shows a country field or `countryChangesResult`. */
  readonly dependsOnCountry?: PlannedFieldId | undefined;
  /** The provider reports that the country changes its answer (`FieldConfigResult.isCountrySensitive`). */
  readonly countryChangesResult?: boolean | undefined;
  /** Counts from CAC evaluation and decode; the plan adds `optionsConflicts`. */
  readonly diagnostics: FormDiagnostics;
  readonly optionsConflicts?: number | undefined;
  /** Reserved for the later address policy; not read in step 1. */
  readonly shouldForceBillingAddress?: boolean | undefined;
}

interface Planned {
  readonly input: InputSpec;
  readonly field: PlannedField;
  readonly implicit: Sensitive<string> | undefined;
  readonly shouldRenderWhenPrefilled: boolean;
}

/**
 * Order: excluded kinds never arrive; a valid prefilled value hides the field unless it renders when prefilled; any
 * visible member shows its atomic group (prefilled members of a visible field are held as `defaults`, not implicit
 * values); a prefilled value that fails the field rules counts as missing and shows the field.
 */
export function planForm(input: PlanInput): CompiledForm {
  // SECURITY: the builder guards every provider's regex before a typed value is matched against it.
  let droppedRegexes = 0;
  const guarded = input.specs.map((spec): FieldSpec => {
    const result = guardRegexRules(spec.rules);
    droppedRegexes += result.dropped;
    return result.dropped === 0 ? spec : { ...spec, rules: result.rules };
  });
  // SECURITY: a spec whose every target the write-path policy refuses is dropped (and counted); a partly refused one
  // keeps only its allowed targets.
  let rejectedTargets = 0;
  const rejectedIds: PlannedFieldId[] = [];
  const allowed: InputSpec[] = [];
  for (const spec of toInputSpecs(guarded)) {
    const members = spec.members.filter((m) =>
      isAllowedWritePath(m.target.path, { intentHasEmail: input.intentHasEmail }),
    );
    // Refused for a reason other than "the intent already has an email" counts as a rejected target.
    const rejected = spec.members.filter(
      (m) => !isAllowedWritePath(m.target.path, { intentHasEmail: false }),
    );
    rejectedTargets += rejected.length;
    if (members.length === 0) {
      if (rejected.length > 0) rejectedIds.push(spec.id);
      continue;
    }
    allowed.push({ ...spec, members });
  }
  const planned = allowed.map((spec) => planField(spec, input.prefill));

  const visibleGroups = new Set<string>();
  const isHiddenWhenPrefilled = (entry: Planned): boolean =>
    entry.implicit !== undefined && !entry.shouldRenderWhenPrefilled;
  for (const entry of planned) {
    const group = groupOf(entry.field.id);
    if (group !== undefined && !isHiddenWhenPrefilled(entry)) visibleGroups.add(group);
  }

  const visible: Planned[] = [];
  const implicit: (readonly [PlannedFieldId, string])[] = [];
  const defaults: (readonly [PlannedFieldId, string])[] = [];
  const targets = new Map<PlannedFieldId, readonly FieldTarget[]>();
  const kinds = new Map<PlannedFieldId, FieldKind>();
  for (const entry of planned) {
    const group = groupOf(entry.field.id);
    kinds.set(entry.field.id, entry.input.kind);
    targets.set(
      entry.field.id,
      entry.input.members.map((m) => m.target),
    );
    if (
      entry.implicit !== undefined &&
      isHiddenWhenPrefilled(entry) &&
      !(group !== undefined && visibleGroups.has(group))
    ) {
      implicit.push([entry.field.id, revealSensitive(entry.implicit)]);
    } else {
      visible.push(entry);
      if (entry.implicit !== undefined)
        defaults.push([entry.field.id, revealSensitive(entry.implicit)]);
    }
  }

  visible.sort((a, b) => a.input.order - b.input.order);
  const defaulted = new Set(defaults.map(([id]) => id));
  const missing = visible
    .filter(
      (entry) =>
        entry.field.required &&
        isBlank(lookupValue(input.values, entry.field.id)) &&
        !defaulted.has(entry.field.id),
    )
    .map((entry) => entry.field.id);
  const countryField = visible.find((entry) => entry.field.kind === "country");
  const countryId = input.dependsOnCountry ?? countryField?.field.id;
  const dependsOnCountry =
    countryId !== undefined && (countryField !== undefined || input.countryChangesResult === true)
      ? countryId
      : undefined;

  const schema: CompiledFormSchema = {
    version: 1,
    paymentMethodType: input.paymentMethodType,
    requiresCardFields: input.requiresCardFields,
    ...(dependsOnCountry !== undefined ? { dependsOnCountry } : {}),
    fields: visible.map((entry) => entry.field),
  };
  return {
    schema,
    implicit: new SealedValues(implicit),
    defaults: new SealedValues(defaults),
    missing,
    targets,
    kinds,
    rejectedIds,
    diagnostics: {
      ...input.diagnostics,
      rejectedTargets: input.diagnostics.rejectedTargets + rejectedTargets,
      droppedRegexes: input.diagnostics.droppedRegexes + droppedRegexes,
      optionsConflicts: input.diagnostics.optionsConflicts + (input.optionsConflicts ?? 0),
    },
  };
}

function planField(spec: InputSpec, prefill: PrefillSource): Planned {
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
  return {
    input: spec,
    field,
    implicit: usable,
    shouldRenderWhenPrefilled: spec.shouldRenderWhenPrefilled,
  };
}

function toField(spec: InputSpec): PlannedField {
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
    scope: scopeOf(spec.id),
    ...(spec.layout !== undefined ? { layout: spec.layout } : {}),
  };
}
