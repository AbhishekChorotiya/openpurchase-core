// Field semantics table: groups, email fan-out, default rules per kind (doc 24 sections 5 and 6). Data, not UI code.

import type {
  FieldGroup,
  PlannedFieldId,
  FieldScope,
  FieldSpec,
  FieldKind,
  FieldTarget,
  RuleRef,
} from "./form-contracts.js";

/** Canonical input id of the billing-contact email fan-out. */
export const EMAIL_INPUT_ID: PlannedFieldId = "email";
const BILLING_EMAIL_ID: PlannedFieldId = "billing.email";

/** One contact field: whose it is, the block it shows in and, when the merchant's `collect` can take it, where it goes. */
export interface ContactField {
  readonly scope: Exclude<FieldScope, "other">;
  readonly group?: FieldGroup;
  // Absent for a phone and the shipping email: a wallet sheet's contact is never written there (m3 decision 3).
  readonly collected?: {
    readonly key: "email" | "billingAddress" | "shippingAddress";
    // In the confirm body.
    readonly path: readonly string[];
    readonly kind: FieldKind;
  };
}

interface ContactRow {
  // A whole id, or, ending in a dot, the start of one: the backend may add a part under it.
  readonly id: string;
  readonly scope: ContactField["scope"];
  readonly group?: FieldGroup;
  // The `collect` option that takes it, and what comes before the id's own segments in the confirm body.
  readonly collect?: {
    readonly key: NonNullable<ContactField["collected"]>["key"];
    readonly root: readonly string[];
  };
}

// Billing details sit with the payment method's data, the email and the shipping address at the root.
const BILLING_ADDRESS = { key: "billingAddress", root: ["payment_method_data"] } as const;
const billing = { scope: "billing", collect: BILLING_ADDRESS } as const;

// The first row that matches: the name parts stand before the rest of the billing address.
const CONTACT_ROWS: readonly ContactRow[] = [
  { id: "billing.address.first_name", group: "name", ...billing },
  { id: "billing.address.last_name", group: "name", ...billing },
  { id: "billing.address.", group: "address", ...billing },
  { id: "billing.phone.", scope: "billing", group: "phone" },
  { id: EMAIL_INPUT_ID, scope: "billing", collect: { key: "email", root: [] } },
  {
    id: "shipping.address.",
    scope: "shipping",
    group: "shipping_address",
    collect: { key: "shippingAddress", root: [] },
  },
  { id: "shipping.phone.", scope: "shipping", group: "shipping_phone" },
  { id: "shipping.email", scope: "shipping" },
];

// Only an email and a country are normalised differently from plain text.
function collectedKind(id: PlannedFieldId): FieldKind {
  if (id === EMAIL_INPUT_ID) return "email";
  return id.endsWith(".address.country") ? "country" : "text";
}

/** The contact field with this id; none for any other field (customer fields, the description, a method's own). */
export function contactFieldOf(id: PlannedFieldId): ContactField | undefined {
  const row = CONTACT_ROWS.find((entry) =>
    entry.id.endsWith(".") ? id.startsWith(entry.id) : id === entry.id,
  );
  if (row === undefined) return undefined;
  const { scope, group, collect } = row;
  return {
    scope,
    ...(group !== undefined ? { group } : {}),
    ...(collect !== undefined
      ? {
          collected: {
            key: collect.key,
            path: [...collect.root, ...id.split(".")],
            kind: collectedKind(id),
          },
        }
      : {}),
  };
}

/** Atomic group of a field id: any visible member shows the whole group. Name stays two fields. */
export function groupOf(id: PlannedFieldId): FieldGroup | undefined {
  return contactFieldOf(id)?.group;
}

/** Whose data an input collects; `other` for all but the contact fields. */
export function scopeOf(id: PlannedFieldId): FieldScope {
  return contactFieldOf(id)?.scope ?? "other";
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
function inputIdOf(id: PlannedFieldId): PlannedFieldId {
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
