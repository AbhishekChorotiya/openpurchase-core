// Public surface of the form engine inside core, consumed by `api` (types) and `session` (the forms engine adapter).
export type {
  CompiledForm,
  ConnectorPair,
  ConnectorRules,
  FieldId,
  FormDiagnostics,
  FormRequest,
  FormWrite,
  RawCacContext,
  RawCacIds,
} from "./types.js";
export { compileCac, evaluateCac, type CacCompileInput, type CompiledCac } from "./cac/index.js";
export { selectCardPairs, type CardNetworksByType, type EligibilityEntry } from "./connectors.js";
export {
  buildEvaluationContext,
  cardWireType,
  mandateType,
  normalizeCountry,
} from "./dimensions.js";
export {
  decodeFields,
  type DecodedField,
  type DecodeEvent,
  type FlatFieldsView,
} from "./decode/index.js";
export { mergeFieldSpecs } from "./merge.js";
export { toFormWrites } from "./patch.js";
export { planForm } from "./plan.js";
export { isBlank, lookupValue, validateForm } from "./validate.js";
