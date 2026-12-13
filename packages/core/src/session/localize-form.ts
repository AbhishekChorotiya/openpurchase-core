// Turns the engine's schema into the public one: resolved label strings, country names, options in the reader's order.
// Pure and shared with the other platforms: the caller supplies the catalog and the locale rules in `FormLabels`.
// SECURITY: reads the schema only, which holds no value of the customer or the payment.
import type { FormField, FormSchema } from "../public/form-schema.js";
import type { InternalFormField, InternalFormSchema } from "./form-api.js";

export interface FormLabels {
  /** The catalog text for the field, else `fallback` (the config's English text). */
  label(id: string, fallback: string): string;
  placeholder(id: string, fallback: string): string;
  /** The display name of an option, such as a country; undefined means none. May throw for a malformed code. */
  option(kind: InternalFormField["kind"], value: string): string | undefined;
  /** Orders two option labels for the matched locale (an `Intl.Collator`'s `compare`). */
  compare(a: string, b: string): number;
}

export function localizeFormSchema(schema: InternalFormSchema, labels: FormLabels): FormSchema {
  return { ...schema, fields: schema.fields.map((field) => localizeField(field, labels)) };
}

function localizeField(field: InternalFormField, labels: FormLabels): FormField {
  const { label, placeholder, options, ...rest } = field;
  return {
    ...rest,
    label: labels.label(field.id, label.text),
    ...(placeholder !== undefined && {
      placeholder: labels.placeholder(field.id, placeholder.text),
    }),
    ...(options !== undefined && { options: localizeOptions(field, options, labels) }),
  };
}

function localizeOptions(
  field: InternalFormField,
  options: readonly { readonly value: string; readonly label?: string }[],
  labels: FormLabels,
): NonNullable<FormField["options"]> {
  const named = options.map(({ value, label }) => {
    const text = optionLabel(field.kind, value, labels) ?? label;
    return text === undefined ? { value } : { value, label: text };
  });
  // Config options come in code order; a list with names is easier to scan in name order.
  if (!named.some((option) => option.label !== undefined)) return named;
  return named.sort((a, b) => labels.compare(a.label ?? a.value, b.label ?? b.value));
}

// One bad code must cost its own label only.
function optionLabel(
  kind: InternalFormField["kind"],
  value: string,
  labels: FormLabels,
): string | undefined {
  try {
    return labels.option(kind, value);
  } catch {
    return undefined;
  }
}
