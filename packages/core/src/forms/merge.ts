// Merge of decoded field specs across eligible connectors (doc 24 section 4). Pure: no DOM, clock or logger.
import type { DecodedField } from "./decode/decode.js";
import type { FieldId, RuleRef } from "./types.js";

/** One decoded, required field of one connector evaluation (U2 decode output). */
export type FieldSpec = DecodedField;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface MergedSpecs {
  readonly specs: readonly FieldSpec[];
  /** Fields whose option lists had no common member (the union was used). */
  readonly optionsConflicts: number;
}

/**
 * Required-if-any: a field is present when any connector set has it (decode emits required fields only).
 * Options: intersection when every connector that lists options lists some; an empty intersection falls back to the
 * union and is counted. `order` is the minimum, `renderWhenPrefilled` the OR; metadata comes from the first set that
 * defines the field (callers pass sets sorted by connector name); rules are united by rule id, first parameters win.
 */
export function mergeFieldSpecs(sets: readonly (readonly FieldSpec[])[]): MergedSpecs {
  const byId = new Map<FieldId, FieldSpec[]>();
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
    if (merged.conflict) optionsConflicts += 1;
    const out: Mutable<FieldSpec> = {
      ...first,
      order: Math.min(...variants.map((v) => v.order)),
      renderWhenPrefilled: variants.some((v) => v.renderWhenPrefilled),
      rules: uniteRules(variants),
    };
    if (merged.options !== undefined) out.options = merged.options;
    else delete out.options;
    specs.push(out);
  }
  return { specs, optionsConflicts };
}

function mergeOptions(variants: readonly FieldSpec[]): {
  readonly options: readonly string[] | undefined;
  readonly conflict: boolean;
} {
  const lists = variants
    .map((v) => v.options)
    .filter((o): o is readonly string[] => o !== undefined);
  const nonEmpty = lists.filter((l) => l.length > 0);
  if (nonEmpty.length === 0) return { options: undefined, conflict: false };
  const union = [...new Set(nonEmpty.flat())];
  // A connector that lists no options does not restrict the choice; only listers constrain each other.
  if (nonEmpty.length !== lists.length || nonEmpty.length === 1)
    return { options: union, conflict: false };
  const inAll = union.filter((value) => nonEmpty.every((l) => l.includes(value)));
  if (inAll.length > 0) return { options: inAll, conflict: false };
  return { options: union, conflict: true };
}

function uniteRules(variants: readonly FieldSpec[]): readonly RuleRef[] {
  const seen = new Set<string>();
  const out: RuleRef[] = [];
  for (const variant of variants) {
    for (const rule of variant.rules) {
      if (seen.has(rule.rule)) continue;
      seen.add(rule.rule);
      out.push(rule);
    }
  }
  return out;
}
