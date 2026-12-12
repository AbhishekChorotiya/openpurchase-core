import type { FieldId, FieldKind, FieldTarget, RuleRef } from "../types.js";
import { readAttributes } from "./attributes.js";
import { COUNTRY_ALPHA2 } from "./country-alpha2.js";
import { lookupKind } from "./kinds.js";
import { decodeRules } from "./rules.js";
import { fieldIdOfTarget, isAllowedTarget, parseTarget } from "./target.js";

/**
 * Flat view of one evaluated Superposition config (output of the CAC evaluator, adapted by the session layer).
 * `base` is a field base such as `billing.address.line1` (without the `dynamic_fields.` prefix); `attribute` has no
 * leading underscore (`is_required`).
 */
export interface FlatFieldsView {
  bases(): Iterable<string>;
  get(base: string, attribute: string): unknown;
}

export interface DecodeOptions {
  /** True when the intent already carries a root `email` (root `email` is then not offered, C11). */
  readonly intentHasEmail: boolean;
}

/** One required field of one evaluated context, before merge. SECURITY: carries config only, never user values. */
export interface DecodedField {
  readonly id: FieldId;
  readonly target: FieldTarget;
  /** Dotted intent path the prefill reader looks up. */
  readonly prefillFrom?: string;
  readonly kind: FieldKind;
  readonly order: number;
  /** Deduplicated; country options are limited to `CountryAlpha2`. */
  readonly options?: readonly string[];
  readonly renderWhenPrefilled: boolean;
  /** `required`, `max_length`, then at most one type rule. */
  readonly rules: readonly RuleRef[];
  readonly maxLength: number;
  readonly autocomplete?: string;
  readonly label: { readonly key?: string; readonly text: string };
  readonly placeholder?: { readonly key?: string; readonly text: string };
}

export interface DecodeEvent {
  readonly event: "rule_unknown" | "kind_unknown" | "target_rejected";
  /** Field id (a config key, not PII). */
  readonly id: string;
}

export interface DecodeResult {
  readonly fields: readonly DecodedField[];
  readonly events: readonly DecodeEvent[];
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

/** Decodes every REQUIRED base of an evaluated config. Optional fields are not offered (doc 24). */
export function decodeFields(flat: FlatFieldsView, options: DecodeOptions): DecodeResult {
  const fields: DecodedField[] = [];
  const events: DecodeEvent[] = [];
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
    if (
      target === undefined ||
      !isAllowedTarget(target.path, { intentHasEmail: options.intentHasEmail })
    ) {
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

    fields.push({
      id,
      target,
      ...(attrs.prefillFrom === undefined ? {} : { prefillFrom: attrs.prefillFrom }),
      kind,
      order: attrs.order,
      ...(normalized.options.length > 0 ? { options: normalized.options } : {}),
      renderWhenPrefilled: attrs.renderWhenPrefilled,
      rules,
      maxLength: attrs.maxLength,
      ...(attrs.autocomplete === undefined ? {} : { autocomplete: attrs.autocomplete }),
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
