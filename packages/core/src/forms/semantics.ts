// Field semantics table: groups, email fan-out, default rules per kind (doc 24 sections 5 and 6). Data, not UI code.
import type { FieldSpec } from "./merge.js";
import type { FieldGroup, FieldId, FieldKind, FieldTarget, RuleRef } from "./types.js";

/** Canonical input id of the billing-contact email fan-out. */
export const EMAIL_INPUT_ID: FieldId = "email";
const BILLING_EMAIL_ID: FieldId = "billing.email";

/** Atomic group of a field id: any visible member shows the whole group. Name stays two fields. */
export function groupOf(id: FieldId): FieldGroup | undefined {
  if (id === "billing.address.first_name" || id === "billing.address.last_name") return "name";
  if (id.startsWith("billing.address.")) return "address";
  if (id.startsWith("billing.phone.")) return "phone";
  if (id.startsWith("shipping.address.")) return "shipping_address";
  if (id.startsWith("shipping.phone.")) return "shipping_phone";
  return undefined;
}

/** Rules every kind carries even when the config names none, so implicit values are checked too. */
export function defaultRules(kind: FieldKind): readonly RuleRef[] {
  if (kind === "email") return [{ rule: "email" }];
  if (kind === "phone") return [{ rule: "phone" }];
  if (kind === "name") return [{ rule: "name" }];
  return [];
}

interface FieldMember {
  readonly id: FieldId;
  readonly target: FieldTarget;
  readonly prefillFrom?: string | undefined;
}

/** One input of the form: a spec plus every field id that receives its value. */
export type InputSpec = Omit<FieldSpec, "target" | "prefillFrom" | "id"> & {
  readonly id: FieldId;
  readonly members: readonly FieldMember[];
};

/** Root `email` and `billing.email` share the one input `email`; `shipping.email` stays separate (C13). */
export function inputIdOf(id: FieldId): FieldId {
  return id === BILLING_EMAIL_ID ? EMAIL_INPUT_ID : id;
}

export function isRootEmailTarget(target: FieldTarget): boolean {
  return target.path.length === 1 && target.path[0] === "email";
}

/** Collapses fan-out members into inputs. Members keep merge order, billing email first for prefill precedence. */
export function toInputSpecs(specs: readonly FieldSpec[]): readonly InputSpec[] {
  const inputs = new Map<FieldId, { first: FieldSpec; members: FieldMember[]; all: FieldSpec[] }>();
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
      renderWhenPrefilled: all.some((s) => s.renderWhenPrefilled),
      label: first.label,
      rules: first.rules,
      maxLength: first.maxLength,
      ...(first.options !== undefined ? { options: first.options } : {}),
      ...(first.placeholder !== undefined ? { placeholder: first.placeholder } : {}),
      ...(first.autocomplete !== undefined ? { autocomplete: first.autocomplete } : {}),
      members,
    });
  }
  return out;
}
