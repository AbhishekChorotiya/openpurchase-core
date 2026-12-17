// Field semantics table: groups, email fan-out, default rules per kind (doc 24 sections 5 and 6). Data, not UI code.

import type {
  FieldGroup,
  PlannedFieldId,
  FieldScope,
  FieldSpec,
  FieldKind,
  FieldTarget,
  RuleRef,
} from "./types.js";

/** Canonical input id of the billing-contact email fan-out. */
export const EMAIL_INPUT_ID: PlannedFieldId = "email";
const BILLING_EMAIL_ID: PlannedFieldId = "billing.email";
const SHIPPING_EMAIL_ID: PlannedFieldId = "shipping.email";

/** Atomic group of a field id: any visible member shows the whole group. Name stays two fields. */
export function groupOf(id: PlannedFieldId): FieldGroup | undefined {
  if (id === "billing.address.first_name" || id === "billing.address.last_name") return "name";
  if (id.startsWith("billing.address.")) return "address";
  if (id.startsWith("billing.phone.")) return "phone";
  if (id.startsWith("shipping.address.")) return "shipping_address";
  if (id.startsWith("shipping.phone.")) return "shipping_phone";
  return undefined;
}

/** Whose data an input collects, from the group table plus the two email inputs; everything else is `other` (customer fields, description). */
export function scopeOf(id: PlannedFieldId): FieldScope {
  const group = groupOf(id);
  if (group === "shipping_address" || group === "shipping_phone" || id === SHIPPING_EMAIL_ID) {
    return "shipping";
  }
  if (group !== undefined || id === EMAIL_INPUT_ID) return "billing";
  return "other";
}

/** Rules every kind carries even when the config names none, so implicit values are checked too. */
export function defaultRules(kind: FieldKind): readonly RuleRef[] {
  if (kind === "email") return [{ rule: "email" }];
  if (kind === "phone") return [{ rule: "phone" }];
  if (kind === "name") return [{ rule: "name" }];
  if (kind === "date_of_birth") return [{ rule: "date_of_birth" }];
  return [];
}

interface FieldMember {
  readonly id: PlannedFieldId;
  readonly target: FieldTarget;
  readonly prefillFrom?: string | undefined;
}

/** One input of the form: a spec plus every field id that receives its value. */
export type InputSpec = Omit<FieldSpec, "target" | "prefillFrom" | "id"> & {
  readonly id: PlannedFieldId;
  readonly members: readonly FieldMember[];
};

/** Root `email` and `billing.email` share the one input `email`; `shipping.email` stays separate (C13). */
export function inputIdOf(id: PlannedFieldId): PlannedFieldId {
  return id === BILLING_EMAIL_ID ? EMAIL_INPUT_ID : id;
}

/** Collapses fan-out members into inputs. Members keep merge order, billing email first for prefill precedence. */
export function toInputSpecs(specs: readonly FieldSpec[]): readonly InputSpec[] {
  const inputs = new Map<
    PlannedFieldId,
    { first: FieldSpec; members: FieldMember[]; all: FieldSpec[] }
  >();
  for (const spec of specs) {
    const id = inputIdOf(spec.id);
    const member: FieldMember = { id: spec.id, target: spec.target, prefillFrom: spec.prefillFrom };
    const entry = inputs.get(id);
    if (!entry) {
      inputs.set(id, { first: spec, members: [member], all: [spec] });
      continue;
    }
    if (!entry.members.some((m) => m.id === spec.id)) {
      // Billing email first: its prefill wins over the root email when both are prefilled with different values.
      if (spec.id === BILLING_EMAIL_ID) entry.members.unshift(member);
      else entry.members.push(member);
    }
    entry.all.push(spec);
  }
  const out: InputSpec[] = [];
  for (const [id, { first, members, all }] of inputs) {
    out.push({
      id,
      kind: first.kind,
      order: Math.min(...all.map((s) => s.order)),
      shouldRenderWhenPrefilled: all.some((s) => s.shouldRenderWhenPrefilled),
      label: first.label,
      rules: first.rules,
      maxLength: first.maxLength,
      ...(first.options !== undefined ? { options: first.options } : {}),
      ...(first.placeholder !== undefined ? { placeholder: first.placeholder } : {}),
      ...(first.autocomplete !== undefined ? { autocomplete: first.autocomplete } : {}),
      ...(first.layout !== undefined ? { layout: first.layout } : {}),
      members,
    });
  }
  return out;
}
