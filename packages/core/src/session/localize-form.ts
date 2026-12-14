// Turns the engine's schema into the public one: resolved label strings, country names, options in the reader's order.
// Pure and shared with the other platforms: the caller supplies the catalog and the locale rules in `FormLabels`.
// SECURITY: reads the schema only, which holds no value of the customer or the payment.
import type { FieldLayout } from "../forms/types.js";
import type { FormField, FormSchema } from "../public/form-schema.js";
import type { InternalFormField, InternalFormSchema } from "./form-api.js";

export interface FormLabels {
  /** The catalog text for the field, else `fallback` (the config's English text). */
  label(id: string, fallback: string): string;
  /** The catalog's example text for the field, when it adds to the label; the config's own placeholder text is never shown. */
  placeholder(id: string): string | undefined;
  /** The display name of an option, such as a country; undefined means none. May throw for a malformed code. */
  option(kind: InternalFormField["kind"], value: string): string | undefined;
  /** Orders two option labels for the matched locale (an `Intl.Collator`'s `compare`). */
  compare(a: string, b: string): number;
}

/** A public field plus the layout hint; only the SDK's own frames get it, never `getFormSchema`. */
export type ProjectedField = FormField & { readonly layout?: FieldLayout };

/** The public schema shape with projected fields: what an SDK frame renders. */
export type ProjectedSchema = Omit<FormSchema, "fields"> & {
  readonly fields: readonly ProjectedField[];
};

export function localizeFormSchema(schema: InternalFormSchema, labels: FormLabels): FormSchema {
  return { ...schema, fields: schema.fields.map((field) => localizeField(field, labels)) };
}

/** Like `localizeFormSchema`, but keeps each field's layout hint for the form frame. */
export function localizeProjectionSchema(
  schema: InternalFormSchema,
  labels: FormLabels,
): ProjectedSchema {
  return {
    ...schema,
    fields: schema.fields.map((field) => ({
      ...localizeField(field, labels),
      ...(field.layout !== undefined && { layout: field.layout }),
    })),
  };
}

// Public keys are listed one by one: `scope`, `layout` and any later engine detail never reach `getFormSchema`.
function localizeField(field: InternalFormField, labels: FormLabels): FormField {
  const { label, options } = field;
  const placeholder = labels.placeholder(field.id);
  return {
    id: field.id,
    kind: field.kind,
    required: field.required,
    label: labels.label(field.id, label.text),
    ...(placeholder !== undefined && { placeholder }),
    ...(options !== undefined && { options: localizeOptions(field, options, labels) }),
    ...(field.autocomplete !== undefined && { autocomplete: field.autocomplete }),
    ...(field.maxLength !== undefined && { maxLength: field.maxLength }),
    rules: field.rules,
    ...(field.composes !== undefined && { composes: field.composes }),
    ...(field.group !== undefined && { group: field.group }),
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
