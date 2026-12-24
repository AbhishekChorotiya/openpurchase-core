// The kinds and rules of a form field (doc 24): the one list of each. The form builder plans with them and `public` publishes
// them. Card, expiry, cvc and network fields have no kind: they never appear in a schema.

/**
 * How to render a field. The union is open: handle an unknown kind like `text`.
 * @since 0.1.0
 */
export type FormFieldKind =
  | "name"
  | "text"
  | "email"
  | "phone"
  | "phone_country_code"
  | "country"
  | "state"
  | "select"
  | "date_of_birth"
  | "bank";

/**
 * A check the merchant may run on its own. Advisory: `validateForm` is authoritative.
 * `regex.pattern` uses the JavaScript-safe subset and may be ignored.
 * @since 0.1.0
 */
export type FormFieldRule =
  | { readonly rule: "required" }
  | { readonly rule: "max_length"; readonly value: number }
  | { readonly rule: "regex"; readonly pattern: string }
  | { readonly rule: "email" }
  | { readonly rule: "phone" }
  | { readonly rule: "name" }
  | { readonly rule: "date_of_birth" };
