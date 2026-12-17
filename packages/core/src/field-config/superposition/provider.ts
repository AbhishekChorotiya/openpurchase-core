// The Superposition (E2) field-config provider: the only code that knows the SDK-config response. It evaluates the
// config's contexts per eligible (payment method type, connector) pair, decodes `dynamic_fields.*`, and merges the
// pairs into one provider-neutral `FieldSpec[]` for the builder (docs 24 and 28).
// SECURITY: the raw config (merchant and profile ids) is revealed here and nowhere else; results hold config only, never
// user or prefill values.
import type {
  CardNetworksByType,
  FieldConfigEvent,
  FieldConfigProvider,
  FieldConfigRequest,
  FieldConfigResult,
  FieldSpec,
} from "../../forms/types.js";
import { type CacCompileInput, type CompiledCac, compileCac } from "./cac/compile.js";
import { evaluateCac } from "./cac/evaluate.js";
import { type EligibilityEntry, selectCardPairs, selectMethodPairs } from "./connectors.js";
import { decodeFields, type FlatFieldsView } from "./decode/decode.js";
import { buildEvaluationContext, cardWireType, normalizeCountry } from "./dimensions.js";
import { mergeFieldSpecs } from "./merge.js";
import type { ConnectorPair, ConnectorRules, RawCacContext, RawCacIds } from "./types.js";

/** Provider id; stable, never contains merchant data. */
const SUPERPOSITION_PROVIDER_ID = "superposition";

const MAX_MEMO_ENTRIES = 64;

/** Structural view of the E2 reader's raw holder content (the provider must not import `api`). */
interface SuperpositionRawConfig {
  readonly contexts: readonly unknown[];
  readonly overrides: Readonly<Record<string, unknown>>;
  readonly defaultConfigs: Readonly<Record<string, unknown>>;
  readonly dimensions: Readonly<Record<string, unknown>>;
  readonly ids: {
    readonly profileId?: string;
    readonly processorMerchantId?: string;
    readonly organizationId?: string;
    readonly providerMerchantId?: string;
  };
}

/** Structural view of the E2 `SdkConfig` reader result; the reader's object is assignable to it. */
export interface SuperpositionConfigSource {
  readonly profile: {
    readonly shouldAlwaysCollectBillingFromWallet: boolean;
    readonly shouldAlwaysCollectShippingFromWallet: boolean;
  };
  readonly paymentMethods: readonly {
    readonly paymentMethod: string;
    readonly paymentMethodType: string;
    readonly criteria: string | undefined;
    readonly rules: readonly { readonly value: string; readonly connectors: readonly string[] }[];
  }[];
  /** SECURITY: sensitive holder; revealed once, here. */
  readonly raw: { reveal(): SuperpositionRawConfig };
}

// Evaluation reads the compiled CAC, not `rules.raw`; the dimension builder only needs ids, profile flags and currency.
const NO_RAW: ConnectorRules["raw"] = {
  contexts: [],
  overrides: {},
  default_configs: {},
  dimensionEnums: {},
};

interface Merged {
  readonly specs: readonly FieldSpec[];
  readonly diagnostics: FieldConfigResult["diagnostics"];
  /** True when any context of the config conditions on `country`, so a country change can change the specs. */
  readonly isCountrySensitive: boolean;
}

/**
 * Builds a provider for one config object (a refreshed config is a new object, so the caller builds a new provider and
 * the old one is collected). Results are memoised by email rule, country, mandate, currency and pairs.
 */
export function createSuperpositionFieldConfig(
  config: SuperpositionConfigSource,
): FieldConfigProvider {
  const raw = config.raw.reveal();
  const countryEnum = readCountryEnum(raw.dimensions);
  const cac = compileCac(toCacInput(raw, countryEnum));
  const base: Omit<ConnectorRules, "pairs"> = {
    raw: NO_RAW,
    ids: toIds(raw),
    profile: {
      shouldAlwaysCollectBillingFromWallet: config.profile.shouldAlwaysCollectBillingFromWallet,
      shouldAlwaysCollectShippingFromWallet: config.profile.shouldAlwaysCollectShippingFromWallet,
    },
  };
  const eligibility = toEligibility(config);
  // Config-only results (no user or prefill values).
  const memo = new Map<string, Merged>();

  return {
    id: SUPERPOSITION_PROVIDER_ID,
    fieldsFor(request) {
      const pairs =
        request.category === "card"
          ? pairsFor(eligibility, request.cardNetworks, request.cardType)
          : selectMethodPairs(eligibility, request);
      const country = normalizeCountry(request.countryCandidate, countryEnum);
      const key = [
        request.category,
        request.paymentMethod,
        request.banks.join(","),
        country ?? "",
        request.currency?.trim().toUpperCase() ?? "",
        request.mandateType,
        pairsKey(pairs),
      ].join("|");
      const cached = memo.get(key);
      if (cached !== undefined) return { ...cached, events: [], isCached: true };
      const { merged, events } = mergeFor({ cac, base, request, pairs, country });
      if (memo.size >= MAX_MEMO_ENTRIES) memo.clear();
      memo.set(key, merged);
      return { ...merged, events, isCached: false };
    },
  };
}

function pairsFor(
  eligibility: readonly EligibilityEntry[],
  networks: CardNetworksByType,
  cardType: string | undefined,
): readonly ConnectorPair[] {
  const wire = cardType === undefined ? undefined : cardWireType(cardType);
  return selectCardPairs(eligibility, networks).filter(
    (pair) => wire === undefined || pair.paymentMethodType === wire,
  );
}

const pairsKey = (pairs: readonly ConnectorPair[]): string =>
  pairs.map((pair) => `${pair.paymentMethodType ?? ""}:${pair.connector}`).join(",");

interface MergeInput {
  readonly cac: CompiledCac;
  readonly base: Omit<ConnectorRules, "pairs">;
  readonly request: FieldConfigRequest;
  readonly pairs: readonly ConnectorPair[];
  readonly country: string | undefined;
}

// Evaluate and decode every pair, then merge. Config only: user and prefill values never enter here.
function mergeFor(input: MergeInput): {
  readonly merged: Merged;
  readonly events: readonly FieldConfigEvent[];
} {
  const { cac, base, request, pairs, country } = input;
  const rules: ConnectorRules = { ...base, currency: request.currency, pairs };
  const sets: (readonly FieldSpec[])[] = [];
  const events: FieldConfigEvent[] = [];
  const counts = {
    rejectedTargets: 0,
    unknownRules: 0,
    unknownKinds: 0,
    droppedRegexes: 0,
    droppedCountries: 0,
  };
  for (const pair of pairs) {
    const flat = evaluateCac(
      cac,
      buildEvaluationContext({
        rules,
        pair,
        country,
        mandate: request.mandateType,
        paymentMethod: request.dimensions?.paymentMethod,
      }),
    );
    const decoded = decodeFields(withoutCardBases(flat));
    sets.push(decoded.fields.map((spec) => withListedBanks(spec, request.banks)));
    events.push(...decoded.events);
    counts.rejectedTargets += decoded.rejectedTargets;
    counts.unknownRules += decoded.unknownRules;
    counts.unknownKinds += decoded.unknownKinds;
    counts.droppedRegexes += decoded.droppedRegexes;
    counts.droppedCountries += decoded.droppedCountries;
  }
  const { specs, optionsConflicts } = mergeFieldSpecs(sets);
  return {
    merged: {
      specs,
      isCountrySensitive: conditionsOnCountry(cac),
      diagnostics: {
        rejectedTargets: counts.rejectedTargets,
        droppedRegexes: counts.droppedRegexes,
        optionsConflicts,
        // The provider's own counts, by the names the telemetry attributes use.
        providerCounts: {
          unsupportedConditions: cac.diagnostics.unsupportedConditions,
          nonRegularDimensions: cac.diagnostics.nonRegularDimensions,
          unknownRules: counts.unknownRules,
          unknownKinds: counts.unknownKinds,
          droppedCountries: counts.droppedCountries,
        },
      },
    },
    events,
  };
}

// A bank field offers the banks the payment lists (E1), never the config's own dropdown: the config's list is shared
// by every connector and holds other methods' banks in another casing (eps lists the iDEAL banks in PascalCase).
function withListedBanks(spec: FieldSpec, banks: readonly string[]): FieldSpec {
  if (spec.kind !== "bank") return spec;
  const listed: { -readonly [K in keyof FieldSpec]: FieldSpec[K] } = { ...spec };
  if (banks.length === 0) delete listed.options;
  else listed.options = banks;
  return listed;
}

function conditionsOnCountry(cac: CompiledCac): boolean {
  const has = (contexts: CompiledCac["always"]): boolean =>
    contexts.some((context) => context.condition.some(([dimension]) => dimension === "country"));
  return has(cac.always) || [...cac.byMethod.values()].some(has);
}

// Card number, expiry and cvc are card fields; the form never offers them (FieldKind in the builder).
function withoutCardBases(flat: ReturnType<typeof evaluateCac>): FlatFieldsView {
  return {
    bases: () => flat.bases().filter((base) => !base.startsWith("card.")),
    get: (base, attribute) => flat.get(base, attribute),
  };
}

// ---- adapters from the E2 reader's shapes to the compiler's structural inputs ----

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function toCacInput(
  raw: SuperpositionRawConfig,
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
function countNonRegular(dimensions: SuperpositionRawConfig["dimensions"]): number {
  let count = 0;
  for (const dimension of Object.values(dimensions)) {
    const type = isRecord(dimension) ? dimension["dimension_type"] : undefined;
    const isRegular = type === "REGULAR" || (isRecord(type) && Object.hasOwn(type, "REGULAR"));
    if (!isRegular) count += 1;
  }
  return count;
}

function readCountryEnum(
  dimensions: SuperpositionRawConfig["dimensions"],
): readonly string[] | undefined {
  const country = Object.hasOwn(dimensions, "country") ? dimensions["country"] : undefined;
  const schema = isRecord(country) ? country["schema"] : undefined;
  const values = isRecord(schema) ? schema["enum"] : undefined;
  if (!Array.isArray(values)) return undefined;
  const strings = values.filter((value): value is string => typeof value === "string");
  return strings.length > 0 ? strings : undefined;
}

function toIds(raw: SuperpositionRawConfig): RawCacIds {
  const { profileId, processorMerchantId, organizationId, providerMerchantId } = raw.ids;
  return {
    ...(profileId !== undefined && { profile_id: profileId }),
    ...(processorMerchantId !== undefined && { processor_merchant_id: processorMerchantId }),
    ...(organizationId !== undefined && { organization_id: organizationId }),
    ...(providerMerchantId !== undefined && { provider_merchant_id: providerMerchantId }),
  };
}

function toEligibility(config: SuperpositionConfigSource): readonly EligibilityEntry[] {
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
