// Merge of decoded field specs across eligible connectors (doc 24 section 4). Pure: no DOM, clock or logger.
import type { PlannedFieldId, FieldSpec, RuleRef } from "../../forms/form-contracts.js";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface MergedSpecs {
  readonly specs: readonly FieldSpec[];
  /** Fields whose option lists had no common member (the union was used). */
  readonly optionsConflicts: number;
}

/**
 * Required-if-any: a field is present when any connector set has it (decode emits required fields only).
 * Options: when any connector lists no options the field is unrestricted (absent); otherwise the intersection, and an
 * empty intersection falls back to the union and is counted. `order` is the minimum, `maxLength` the MINIMUM (the
 * strictest connector wins), `shouldRenderWhenPrefilled` the OR; metadata comes from the first set that defines the field
 * (callers pass sets sorted by connector name); rules are united by (rule, pattern) so every distinct regex is kept.
 */
export function mergeFieldSpecs(sets: readonly (readonly FieldSpec[])[]): MergedSpecs {
  const byId = new Map<PlannedFieldId, FieldSpec[]>();
  for (const set of sets) {
    for (const spec of set) {
      const list = byId.get(spec.id);
      if (list) list.push(spec);
      else byId.set(spec.id, [spec]);
    }
  }
  const specs: FieldSpec[] = [];
  let optionsConflicts = 0;
  for (const variants of byId.values()) {
    const first = variants[0];
    if (!first) continue;
    const merged = mergeOptions(variants);
    const maxLength = Math.min(...variants.map((v) => v.maxLength));
    if (merged.hasConflict) optionsConflicts += 1;
    const out: Mutable<FieldSpec> = {
      ...first,
      order: Math.min(...variants.map((v) => v.order)),
      maxLength,
      shouldRenderWhenPrefilled: variants.some((v) => v.shouldRenderWhenPrefilled),
      rules: uniteRules(variants, maxLength),
    };
    if (merged.options !== undefined) out.options = merged.options;
    else delete out.options;
    specs.push(out);
  }
  return { specs, optionsConflicts };
}

function mergeOptions(variants: readonly FieldSpec[]): {
  readonly options: readonly string[] | undefined;
  readonly hasConflict: boolean;
} {
  const lists: (readonly string[])[] = [];
  for (const variant of variants) {
    // A connector that lists no options leaves the choice open, so the field is unrestricted.
    if (variant.options === undefined || variant.options.length === 0)
      return { options: undefined, hasConflict: false };
    lists.push(variant.options);
  }
  const union = [...new Set(lists.flat())];
  if (lists.length === 1) return { options: union, hasConflict: false };
  const inAll = union.filter((value) => lists.every((l) => l.includes(value)));
  if (inAll.length > 0) return { options: inAll, hasConflict: false };
  return { options: union, hasConflict: true };
}

function uniteRules(variants: readonly FieldSpec[], maxLength: number): readonly RuleRef[] {
  const seen = new Set<string>();
  const out: RuleRef[] = [];
  for (const variant of variants) {
    for (const rule of variant.rules) {
      const key = rule.rule === "regex" ? `regex\u0000${rule.pattern}` : rule.rule;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(rule.rule === "max_length" ? { rule: "max_length", value: maxLength } : rule);
    }
  }
  return out;
}
