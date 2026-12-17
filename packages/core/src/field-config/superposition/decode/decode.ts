import { fieldIdOfTarget, parseTarget } from "../../../forms/write-path.js";
import {
  type FieldConfigEvent,
  type FieldKind,
  type FieldLayout,
  type FieldSpec,
} from "../../../forms/types.js";
import { type RawAttributes, readAttributes } from "./attributes.js";
import { COUNTRY_ALPHA2 } from "./country-alpha2.js";
import { lookupKind } from "./kinds.js";
import { decodeRules } from "./rules.js";

/**
 * Flat view of one evaluated Superposition config (output of the CAC evaluator, adapted by the session layer).
 * `base` is a field base such as `billing.address.line1` (without the `dynamic_fields.` prefix); `attribute` has no
 * leading underscore (`is_required`).
 */
export interface FlatFieldsView {
  bases(): Iterable<string>;
  get(base: string, attribute: string): unknown;
}

export interface DecodeResult {
  readonly fields: readonly FieldSpec[];
  readonly events: readonly FieldConfigEvent[];
  readonly rejectedTargets: number;
  readonly unknownRules: number;
  readonly unknownKinds: number;
  readonly droppedRegexes: number;
  readonly droppedCountries: number;
}

const COUNTRIES: ReadonlySet<string> = new Set(COUNTRY_ALPHA2);

interface OptionsResult {
  readonly options: readonly string[];
  readonly dropped: number;
}

function normalizeOptions(raw: readonly string[], kind: FieldKind): OptionsResult {
  const seen = new Set<string>();
  let dropped = 0;
  for (const entry of raw) {
    const value = kind === "country" ? entry.trim().toUpperCase() : entry.trim();
    if (value === "") continue;
    if (kind === "country" && !COUNTRIES.has(value)) {
      dropped++;
      continue;
    }
    seen.add(value);
  }
  return { options: [...seen], dropped };
}

const MAX_LAYOUT_ROW_LENGTH = 64;
const MAX_LAYOUT_WEIGHT = 4;

// A row id past the cap is a malformed hint: no layout. A missing or out-of-range ratio is one share of the row.
function layoutOf(attrs: RawAttributes): FieldLayout | undefined {
  const { layoutRowId: row, layoutWidthRatio: ratio } = attrs;
  if (row === undefined || row.length > MAX_LAYOUT_ROW_LENGTH) return undefined;
  const isWeight =
    ratio !== undefined && Number.isInteger(ratio) && ratio >= 1 && ratio <= MAX_LAYOUT_WEIGHT;
  return { row, weight: isWeight ? ratio : 1 };
}

/** Decodes every REQUIRED base (every required field is kept; the builder's denylist decides where it may write) of an evaluated config. Optional fields are not offered (doc 24). */
export function decodeFields(flat: FlatFieldsView): DecodeResult {
  const fields: FieldSpec[] = [];
  const events: FieldConfigEvent[] = [];
  const counts = {
    rejectedTargets: 0,
    unknownRules: 0,
    unknownKinds: 0,
    droppedRegexes: 0,
    droppedCountries: 0,
  };

  for (const base of flat.bases()) {
    const attrs = readAttributes((attribute) => flat.get(base, attribute));
    if (!attrs.isRequired) continue;

    const target = attrs.writePath === undefined ? undefined : parseTarget(attrs.writePath);
    if (target === undefined) {
      // Only a malformed path is refused here; the builder's write-path policy decides on every other path.
      // The base is a config key, so it is safe to report; the (maybe attacker-shaped) path is not.
      counts.rejectedTargets++;
      events.push({ event: "target_rejected", id: base });
      continue;
    }
    const id = fieldIdOfTarget(target);

    const lookup = lookupKind(attrs.renderType);
    if (lookup.status === "excluded") continue;
    let kind: FieldKind = "text";
    if (lookup.status === "kind") kind = lookup.kind;
    else {
      counts.unknownKinds++;
      events.push({ event: "kind_unknown", id });
    }

    const decoded = decodeRules(attrs.ruleType, attrs.regexPattern, attrs.maxLength);
    if (decoded.hasUnknownRule) {
      counts.unknownRules++;
      events.push({ event: "rule_unknown", id });
    }
    let rules = decoded.rules;
    if (decoded.hasDroppedRegex) {
      counts.droppedRegexes++;
      events.push({ event: "rule_unknown", id });
      // An email field loses its pattern: keep the plain email check so it is still validated.
      if (kind === "email") rules = [...rules, { rule: "email" }];
    }

    // `extended` wins when non-empty (the old SDK ignored it).
    const rawOptions = attrs.extendedOptions.length > 0 ? attrs.extendedOptions : attrs.options;
    const normalized = normalizeOptions(rawOptions, kind);
    counts.droppedCountries += normalized.dropped;

    const layout = layoutOf(attrs);
    fields.push({
      id,
      target,
      ...(attrs.prefillFrom === undefined ? {} : { prefillFrom: attrs.prefillFrom }),
      kind,
      order: attrs.order,
      ...(normalized.options.length > 0 ? { options: normalized.options } : {}),
      shouldRenderWhenPrefilled: attrs.shouldRenderWhenPrefilled,
      rules,
      maxLength: attrs.maxLength,
      ...(attrs.autocomplete === undefined ? {} : { autocomplete: attrs.autocomplete }),
      ...(layout === undefined ? {} : { layout }),
      label: {
        ...(attrs.labelKey === undefined ? {} : { key: attrs.labelKey }),
        text: attrs.labelText ?? id,
      },
      ...(attrs.placeholderText === undefined
        ? {}
        : {
            placeholder: {
              ...(attrs.placeholderKey === undefined ? {} : { key: attrs.placeholderKey }),
              text: attrs.placeholderText,
            },
          }),
    });
  }
  return { fields, events, ...counts };
}
