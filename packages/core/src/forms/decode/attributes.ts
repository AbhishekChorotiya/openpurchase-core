// Attribute table: one row per `dynamic_fields.<base>._<attribute>` the decoder reads. Everything else (layout,
// keyboard type, input format) is renderer business and ignored in step 1.

export interface RawAttributes {
  readonly isRequired: boolean;
  readonly writePath?: string;
  readonly prefillFrom?: string;
  readonly renderType?: string;
  readonly order: number;
  readonly options: readonly string[];
  readonly extendedOptions: readonly string[];
  readonly renderWhenPrefilled: boolean;
  readonly ruleType?: string;
  readonly regexPattern?: string;
  readonly maxLength: number;
  readonly autocomplete?: string;
  readonly labelKey?: string;
  readonly labelText?: string;
  readonly placeholderKey?: string;
  readonly placeholderText?: string;
}

const DEFAULT_ORDER = 1000;
const DEFAULT_MAX_LENGTH = 255;

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function asList(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function asPositiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

function asOrder(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_ORDER;
}

/** Reads the attribute table for one base. `get` takes the attribute name without the leading underscore. */
export function readAttributes(get: (attribute: string) => unknown): RawAttributes {
  const out: { -readonly [K in keyof RawAttributes]: RawAttributes[K] } = {
    isRequired: get("is_required") === true,
    order: asOrder(get("field_display_order")),
    options: asList(get("dropdown_options")),
    extendedOptions: asList(get("extended_dropdown_options")),
    renderWhenPrefilled: get("render_when_prefilled") === true,
    maxLength: asPositiveInt(get("max_input_length"), DEFAULT_MAX_LENGTH),
  };
  const optional: [keyof RawAttributes, string][] = [
    ["writePath", "confirm_request_write_path"],
    ["prefillFrom", "intent_data_read_path"],
    ["renderType", "field_render_type"],
    ["ruleType", "validation_rule_type"],
    ["regexPattern", "validation_regex_pattern"],
    ["autocomplete", "html_autocomplete_attribute"],
    ["labelKey", "label_localization_key"],
    ["labelText", "default_label_text"],
    ["placeholderKey", "placeholder_localization_key"],
    ["placeholderText", "default_placeholder_text"],
  ];
  for (const [key, attribute] of optional) {
    const value = asString(get(attribute));
    if (value !== undefined) Object.assign(out, { [key]: value });
  }
  return out;
}
