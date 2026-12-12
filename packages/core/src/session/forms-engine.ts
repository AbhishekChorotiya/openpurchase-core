// The session's form engine: adapts E1 (payment methods, intent prefill) and E2 (SDK config) to the pure `forms` layer
// and compiles the extra fields a confirm needs (doc 24). It never blocks or fails a session: E2 missing, late or
// unreadable gives an empty form.
// SECURITY: the raw config (merchant and profile ids) and the prefill (customer PII) are read here and nowhere else in
// the session; only counts, field ids, rule ids and kinds are logged (doc 09).
import type { PaymentMethodList, SdkConfig, SdkConfigRaw } from "../api/index.js";
import {
  buildEvaluationContext,
  type CacCompileInput,
  type CardNetworksByType,
  type CompiledCac,
  type CompiledForm,
  compileCac,
  type ConnectorPair,
  type ConnectorRules,
  decodeFields,
  type DecodeEvent,
  type DecodedField,
  type EligibilityEntry,
  evaluateCac,
  isBlank,
  type FieldId,
  type FlatFieldsView,
  type FormDiagnostics,
  type FormRequest,
  lookupValue,
  mandateType,
  mergeFieldSpecs,
  normalizeCountry,
  planForm,
  type RawCacContext,
  type RawCacIds,
  selectCardPairs,
  cardWireType,
} from "../forms/index.js";
import { markSensitive, type Sensitive } from "../lib/index.js";
import type { ClockPort } from "../ports/index.js";
import { type Logger, safe } from "../telemetry/index.js";
import type { SdkConfigSlot } from "./sdk-config-slot.js";

/** How long a confirm waits for a late E2 before it goes on without extra fields (doc 24 §5). */
export const E2_WAIT_MS = 1500;

// Evaluation reads the compiled CAC, not `rules.raw`; the dimension builder only needs ids, profile flags and currency.
const NO_RAW: ConnectorRules["raw"] = {
  contexts: [],
  overrides: {},
  default_configs: {},
  dimensionEnums: {},
};
const COUNTRY_FIELD: FieldId = "billing.address.country";
const MAX_MEMO_ENTRIES = 64;
const DECODE_EVENTS = {
  rule_unknown: "forms.rule_unknown",
  kind_unknown: "forms.kind_unknown",
  target_rejected: "forms.target_rejected",
} as const satisfies Record<DecodeEvent["event"], string>;

export interface FormsEngineDeps {
  readonly slot: Pick<SdkConfigSlot, "whenSettled">;
  readonly getList: () => PaymentMethodList | undefined;
  readonly clock: Pick<ClockPort, "now">;
  readonly logger: Logger;
}

interface CompileOptions {
  /** A saved card's wire type (`credit` or `debit`): only connectors of that type are asked. */
  readonly cardType?: string | undefined;
}

export interface FormsEngine {
  /**
   * Compiles the fields the confirm must still collect. Waits at most `E2_WAIT_MS` for E2; without a usable config
   * (or list) the form is empty. Never throws for a config problem.
   */
  compile(request: FormRequest, options?: CompileOptions): Promise<CompiledForm>;
}

interface Merged {
  readonly specs: readonly DecodedField[];
  readonly optionsConflicts: number;
  readonly diagnostics: FormDiagnostics;
}

// Everything derived from one SdkConfig object; a refreshed config is a new object, so the old entry is collected.
interface Prepared {
  readonly cac: CompiledCac;
  readonly base: Omit<ConnectorRules, "pairs">;
  readonly eligibility: readonly EligibilityEntry[];
  readonly countryEnum: readonly string[] | undefined;
  // Config-only results (no user or prefill values) keyed by email rule, country, mandate and pairs.
  readonly merged: Map<string, Merged>;
}

export function createFormsEngine(deps: FormsEngineDeps): FormsEngine {
  const { slot, getList, clock, logger } = deps;
  const prepared = new WeakMap<SdkConfig, Prepared>();

  const prepare = (config: SdkConfig): Prepared => {
    const existing = prepared.get(config);
    if (existing !== undefined) return existing;
    const raw = config.raw.reveal();
    const countryEnum = readCountryEnum(raw.dimensions);
    const entry: Prepared = {
      cac: compileCac(toCacInput(raw, countryEnum)),
      base: {
        raw: NO_RAW,
        ids: toIds(raw),
        profile: {
          alwaysCollectBillingFromWallet: config.profile.alwaysCollectBillingFromWallet,
          alwaysCollectShippingFromWallet: config.profile.alwaysCollectShippingFromWallet,
        },
      },
      eligibility: toEligibility(config),
      countryEnum,
      merged: new Map(),
    };
    prepared.set(config, entry);
    return entry;
  };

  return {
    async compile(request, options = {}) {
      const startedAt = clock.now();
      const list = getList();
      if (list === undefined || request.paymentMethod !== "card") return emptyForm(request);
      const state = await slot.whenSettled(E2_WAIT_MS);
      if (state.status !== "ready") return emptyForm(request);
      // The list can change (refresh, terminal status) while E2 is awaited; read it again.
      const current = getList() ?? list;
      const entry = prepare(state.config);
      const { prefill } = current;

      const pairs = pairsFor(entry, current, options.cardType);
      const country = normalizeCountry(
        countryCandidate(request, prefill.get(COUNTRY_FIELD)),
        entry.countryEnum,
      );
      const hasIntentEmail = prefill.has("email");
      const key = [hasIntentEmail, country ?? "", request.mandateType, pairsKey(pairs)].join("|");
      let merged = entry.merged.get(key);
      const isMemoMiss = merged === undefined;
      merged ??= mergeFor(entry, current, { pairs, country, hasIntentEmail, request, logger });
      if (isMemoMiss) {
        if (entry.merged.size >= MAX_MEMO_ENTRIES) entry.merged.clear();
        entry.merged.set(key, merged);
      }

      const compiled = planForm({
        specs: merged.specs,
        paymentMethodType: "card",
        requiresSecureCardFields: true,
        prefill,
        values: request.values,
        dependsOnCountry: COUNTRY_FIELD,
        diagnostics: merged.diagnostics,
        optionsConflicts: merged.optionsConflicts,
        forceBillingAddress: request.forceBillingAddress,
      });
      if (isMemoMiss) logCompiled(logger, compiled, clock.now() - startedAt);
      return compiled;
    },
  };
}

function emptyForm(request: FormRequest): CompiledForm {
  return {
    schema: {
      version: 1,
      paymentMethodType: request.paymentMethod,
      requiresSecureCardFields: true,
      fields: [],
    },
    implicit: markSensitive({}),
    missing: [],
    targets: new Map(),
    diagnostics: zeroDiagnostics(),
  };
}

function zeroDiagnostics(): FormDiagnostics {
  return {
    unsupportedConditions: 0,
    nonRegularDimensions: 0,
    unknownRules: 0,
    unknownKinds: 0,
    rejectedTargets: 0,
    droppedRegexes: 0,
    optionsConflicts: 0,
    droppedCountries: 0,
  };
}

// A typed country wins over the intent's; the first non-blank candidate is the one that is normalised.
function countryCandidate(
  request: FormRequest,
  prefilled: Sensitive<string> | undefined,
): Sensitive<string> | undefined {
  for (const candidate of [
    request.billingCountry,
    lookupValue(request.values, COUNTRY_FIELD),
    prefilled,
  ]) {
    if (candidate !== undefined && !isBlank(candidate)) return candidate;
  }
  return undefined;
}

function pairsFor(
  entry: Prepared,
  list: PaymentMethodList,
  cardType: string | undefined,
): readonly ConnectorPair[] {
  const byType = list.cardNetworksByType;
  const networks: CardNetworksByType = {
    credit: Object.hasOwn(byType, "credit") ? byType["credit"] : undefined,
    debit: Object.hasOwn(byType, "debit") ? byType["debit"] : undefined,
  };
  const wire = cardType === undefined ? undefined : cardWireType(cardType);
  return selectCardPairs(entry.eligibility, networks).filter(
    (pair) => wire === undefined || pair.paymentMethodType === wire,
  );
}

const pairsKey = (pairs: readonly ConnectorPair[]): string =>
  pairs.map((pair) => `${pair.paymentMethodType}:${pair.connector}`).join(",");

interface MergeInput {
  readonly pairs: readonly ConnectorPair[];
  readonly country: string | undefined;
  readonly hasIntentEmail: boolean;
  readonly request: FormRequest;
  readonly logger: Logger;
}

// Evaluate and decode every pair, then merge. Config only: user and prefill values never enter here.
function mergeFor(entry: Prepared, list: PaymentMethodList, input: MergeInput): Merged {
  const { pairs, country, hasIntentEmail, request, logger } = input;
  const rules: ConnectorRules = {
    ...entry.base,
    currency: list.payment.currency,
    pairs,
  };
  const sets: (readonly DecodedField[])[] = [];
  const events: DecodeEvent[] = [];
  const counts = {
    rejectedTargets: 0,
    unknownRules: 0,
    unknownKinds: 0,
    droppedRegexes: 0,
    droppedCountries: 0,
  };
  for (const pair of pairs) {
    const flat = evaluateCac(
      entry.cac,
      buildEvaluationContext({ rules, pair, country, mandate: request.mandateType }),
    );
    const decoded = decodeFields(withoutCardBases(flat), { intentHasEmail: hasIntentEmail });
    sets.push(decoded.fields);
    events.push(...decoded.events);
    counts.rejectedTargets += decoded.rejectedTargets;
    counts.unknownRules += decoded.unknownRules;
    counts.unknownKinds += decoded.unknownKinds;
    counts.droppedRegexes += decoded.droppedRegexes;
    counts.droppedCountries += decoded.droppedCountries;
  }
  const { specs, optionsConflicts } = mergeFieldSpecs(sets);
  // SECURITY: ids here are config keys (`billing.address.city`), never values.
  for (const event of events)
    logger.log(DECODE_EVENTS[event.event], { id: safe(event.id) }, "WARN");
  return {
    specs,
    optionsConflicts,
    diagnostics: {
      ...counts,
      unsupportedConditions: entry.cac.diagnostics.unsupportedConditions,
      nonRegularDimensions: entry.cac.diagnostics.nonRegularDimensions,
      optionsConflicts: 0,
    },
  };
}

// Card number, expiry and cvc are secure fields; the form never offers them (types.ts FieldKind).
function withoutCardBases(flat: ReturnType<typeof evaluateCac>): FlatFieldsView {
  return {
    bases: () => flat.bases().filter((base) => !base.startsWith("card.")),
    get: (base, attribute) => flat.get(base, attribute),
  };
}

function logCompiled(logger: Logger, compiled: CompiledForm, durationMs: number): void {
  const { diagnostics } = compiled;
  logger.log("forms.schema_compiled", {
    "openpurchase.payment_method.type": safe("card"),
    field_count: compiled.schema.fields.length,
    duration_ms: durationMs,
    sources: [safe("e2")],
  });
  logger.log("forms.cac_diagnostics", {
    unsupported_conditions: diagnostics.unsupportedConditions,
    non_regular_dimensions: diagnostics.nonRegularDimensions,
    options_conflicts: diagnostics.optionsConflicts,
    dropped_countries: diagnostics.droppedCountries,
    dropped_regexes: diagnostics.droppedRegexes,
    rejected_targets: diagnostics.rejectedTargets,
  });
}

// ---- adapters from the E2 reader's shapes to the structural inputs of `forms` ----

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function toCacInput(
  raw: SdkConfigRaw,
  countryEnum: readonly string[] | undefined,
): CacCompileInput {
  return {
    // The compiler checks every context, override and default shape itself (untrusted input).
    contexts: raw.contexts as readonly RawCacContext[],
    overrides: raw.overrides as CacCompileInput["overrides"],
    default_configs: raw.defaultConfigs,
    dimensionEnums: countryEnum === undefined ? {} : { country: countryEnum },
    nonRegularDimensions: countNonRegular(raw.dimensions),
  };
}

// `dimension_type` is `{ REGULAR: {} }` for a plain dimension; anything else is a cohort the engine does not evaluate.
function countNonRegular(dimensions: SdkConfigRaw["dimensions"]): number {
  let count = 0;
  for (const dimension of Object.values(dimensions)) {
    const type = isRecord(dimension) ? dimension["dimension_type"] : undefined;
    const isRegular = type === "REGULAR" || (isRecord(type) && Object.hasOwn(type, "REGULAR"));
    if (!isRegular) count += 1;
  }
  return count;
}

function readCountryEnum(dimensions: SdkConfigRaw["dimensions"]): readonly string[] | undefined {
  const country = Object.hasOwn(dimensions, "country") ? dimensions["country"] : undefined;
  const schema = isRecord(country) ? country["schema"] : undefined;
  const values = isRecord(schema) ? schema["enum"] : undefined;
  if (!Array.isArray(values)) return undefined;
  const strings = values.filter((value): value is string => typeof value === "string");
  return strings.length > 0 ? strings : undefined;
}

function toIds(raw: SdkConfigRaw): RawCacIds {
  const { profileId, processorMerchantId, organizationId, providerMerchantId } = raw.ids;
  return {
    ...(profileId !== undefined && { profile_id: profileId }),
    ...(processorMerchantId !== undefined && { processor_merchant_id: processorMerchantId }),
    ...(organizationId !== undefined && { organization_id: organizationId }),
    ...(providerMerchantId !== undefined && { provider_merchant_id: providerMerchantId }),
  };
}

function toEligibility(config: SdkConfig): readonly EligibilityEntry[] {
  return config.paymentMethods.map((method) => ({
    payment_method: method.paymentMethod,
    payment_method_types: [
      {
        payment_method_type: method.paymentMethodType,
        payment_method_criteria: method.criteria,
        criteria_rules: method.rules.map((rule) => ({
          criteria_value: rule.value,
          eligible_connectors: rule.connectors,
        })),
      },
    ],
  }));
}

/** The mandate dimension of a list's payment (doc 24 §5). */
export function mandateOf(list: PaymentMethodList): "mandate" | "non_mandate" {
  return mandateType(list.payment.kind);
}
