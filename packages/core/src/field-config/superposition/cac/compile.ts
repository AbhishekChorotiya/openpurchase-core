// Compiles the Superposition `raw_configs` (E2) into an indexed, immutable structure (doc 24 §5).
// Pure: no DOM, clock, random or logger. Problems come back as counts in `diagnostics`, never as values.
import type { ConditionScalar, RawCacConfig } from "../types.js";

const KEY_PREFIX = "dynamic_fields.";
const ATTRIBUTE_SEPARATOR = "._";

/** Compile input: the structural raw config plus the adapter's count of non-REGULAR dimensions. */
export interface CacCompileInput extends RawCacConfig {
  /** Dimensions whose `dimension_type` is not `REGULAR` (cohorts); counted, never evaluated. */
  readonly nonRegularDimensions?: number | undefined;
}

interface CacDiagnostics {
  /** Contexts that are not `{ condition: object, override_with_keys: string[], priority: number }`. */
  readonly skippedContexts: number;
  /** Contexts with an array/object/null condition value; they never match. */
  readonly unsupportedConditions: number;
  readonly nonRegularDimensions: number;
  /** `dynamic_fields.*` keys without a `._` attribute separator. */
  readonly ignoredKeys: number;
  /** Override keys absent from the defaults (ignored, as the Superposition library does). */
  readonly unknownOverrideKeys: number;
  /** `override_with_keys` ids without an override blob. */
  readonly missingOverrides: number;
}

export interface CompiledCacContext {
  /** Position after the stable priority sort. */
  readonly order: number;
  readonly condition: readonly (readonly [string, ConditionScalar])[];
  /** Override entries to apply, in `override_with_keys` order: `[base, attribute, value]`. */
  readonly patch: readonly (readonly [string, string, unknown])[];
}

/** Defaults by base then attribute (attribute without the leading underscore). Maps avoid prototype keys. */
type CacDefaults = ReadonlyMap<string, ReadonlyMap<string, unknown>>;

export interface CompiledCac {
  readonly defaults: CacDefaults;
  /** Sorted base ids of the defaults. */
  readonly bases: readonly string[];
  /** Contexts bucketed by their `payment_method` condition; the rest go to `always`. */
  readonly byMethod: ReadonlyMap<string, readonly CompiledCacContext[]>;
  readonly always: readonly CompiledCacContext[];
  readonly countryEnum: readonly string[] | undefined;
  readonly diagnostics: CacDiagnostics;
}

interface SplitKey {
  readonly base: string;
  readonly attribute: string;
}

/** Splits `dynamic_fields.<base>._<attribute>` on the LAST `._`; `undefined` for other keys. */
function splitDynamicKey(key: string): SplitKey | undefined {
  if (!key.startsWith(KEY_PREFIX)) return undefined;
  const rest = key.slice(KEY_PREFIX.length);
  const at = rest.lastIndexOf(ATTRIBUTE_SEPARATOR);
  if (at <= 0 || at + ATTRIBUTE_SEPARATOR.length >= rest.length) return undefined;
  return { base: rest.slice(0, at), attribute: rest.slice(at + ATTRIBUTE_SEPARATOR.length) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isScalar(value: unknown): value is ConditionScalar {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/** Compiles once per E2 load. Input is untrusted: every shape is checked here. */
export function compileCac(raw: CacCompileInput): CompiledCac {
  let skippedContexts = 0;
  let unsupportedConditions = 0;
  let ignoredKeys = 0;
  let unknownOverrideKeys = 0;
  let missingOverrides = 0;

  const defaults = new Map<string, Map<string, unknown>>();
  const defaultConfigs: Record<string, unknown> = isRecord(raw.default_configs)
    ? raw.default_configs
    : {};
  for (const [key, value] of Object.entries(defaultConfigs)) {
    if (!key.startsWith(KEY_PREFIX)) continue; // `checkout_sdk.*` and others are not form config.
    const split = splitDynamicKey(key);
    if (!split) {
      ignoredKeys += 1;
      continue;
    }
    let attributes = defaults.get(split.base);
    if (!attributes) defaults.set(split.base, (attributes = new Map<string, unknown>()));
    attributes.set(split.attribute, value);
  }

  const overrides: Record<string, unknown> = isRecord(raw.overrides) ? raw.overrides : {};
  const rawContexts: readonly unknown[] = Array.isArray(raw.contexts) ? raw.contexts : [];
  const accepted: {
    index: number;
    priority: number;
    context: Omit<CompiledCacContext, "order">;
  }[] = [];

  rawContexts.forEach((item, index) => {
    if (
      !isRecord(item) ||
      !isRecord(item["condition"]) ||
      !Array.isArray(item["override_with_keys"]) ||
      typeof item["priority"] !== "number" ||
      !Number.isFinite(item["priority"])
    ) {
      skippedContexts += 1;
      return;
    }
    const condition: [string, ConditionScalar][] = [];
    for (const [dimension, value] of Object.entries(item["condition"])) {
      if (isScalar(value)) condition.push([dimension, value]);
      else {
        unsupportedConditions += 1;
        return;
      }
    }
    const patch: [string, string, unknown][] = [];
    for (const id of item["override_with_keys"]) {
      const override = typeof id === "string" ? overrides[id] : undefined;
      if (!isRecord(override)) {
        missingOverrides += 1;
        continue;
      }
      for (const [key, value] of Object.entries(override)) {
        if (!key.startsWith(KEY_PREFIX)) continue;
        const split = splitDynamicKey(key);
        if (!split || !defaults.get(split.base)?.has(split.attribute)) {
          unknownOverrideKeys += 1;
          continue;
        }
        patch.push([split.base, split.attribute, value]);
      }
    }
    accepted.push({ index, priority: item["priority"], context: { condition, patch } });
  });

  // Stable ascending sort by priority; array order breaks ties. The last matching context wins.
  accepted.sort((a, b) => a.priority - b.priority || a.index - b.index);
  const byMethod = new Map<string, CompiledCacContext[]>();
  const always: CompiledCacContext[] = [];
  accepted.forEach(({ context }, order) => {
    const compiled: CompiledCacContext = { order, ...context };
    const method = context.condition.find(([dimension]) => dimension === "payment_method")?.[1];
    if (typeof method === "string") {
      const bucket = byMethod.get(method);
      if (bucket) bucket.push(compiled);
      else byMethod.set(method, [compiled]);
    } else always.push(compiled);
  });

  const countries = isRecord(raw.dimensionEnums) ? raw.dimensionEnums["country"] : undefined;
  return {
    defaults,
    bases: [...defaults.keys()].sort(),
    byMethod,
    always,
    countryEnum: Array.isArray(countries)
      ? countries.filter((entry): entry is string => typeof entry === "string")
      : undefined,
    diagnostics: {
      skippedContexts,
      unsupportedConditions,
      nonRegularDimensions:
        typeof raw.nonRegularDimensions === "number" && raw.nonRegularDimensions > 0
          ? raw.nonRegularDimensions
          : 0,
      ignoredKeys,
      unknownOverrideKeys,
      missingOverrides,
    },
  };
}
