// Public surface of the field-config layer: pluggable providers of the fields a payment must still collect (doc 28).
// A provider implements `FieldConfigProvider` from `forms`; the session picks one at construction.
export { createSuperpositionFieldConfig } from "./superposition/provider.js";
export { mandateType } from "./superposition/dimensions.js";
