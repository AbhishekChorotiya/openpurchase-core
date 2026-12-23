// Evaluates a compiled CAC for one context (doc 24 §5): strict equality on every condition dimension, contexts applied
// in ascending priority order, each override key REPLACES the previous value. Pure and allocation-light: an
// evaluation copies only the keys that matching contexts touch.
import type { CompiledCac, CompiledCacContext } from "./compile.js";

/** Evaluation context: dimension name -> scalar. A dimension absent here never matches a condition on it; a value that is not a scalar never equals one. */
export type CacContext = Readonly<Record<string, unknown>>;

/** Resolved attributes per field base. Attribute names may be given with or without the leading `_`. */
export interface FlatFields {
  get(base: string, attribute: string): unknown;
  has(base: string, attribute: string): boolean;
  /** Every base present in the defaults, sorted. */
  bases(): readonly string[];
}

const bare = (attribute: string): string =>
  attribute.startsWith("_") ? attribute.slice(1) : attribute;

function matches(compiledContext: CompiledCacContext, context: CacContext): boolean {
  for (const [dimension, expected] of compiledContext.condition) {
    if (!Object.hasOwn(context, dimension) || context[dimension] !== expected) return false;
  }
  return true;
}

export function evaluateCac(compiled: CompiledCac, context: CacContext): FlatFields {
  const method = Object.hasOwn(context, "payment_method") ? context["payment_method"] : undefined;
  const bucket = typeof method === "string" ? compiled.byMethod.get(method) : undefined;
  // A context conditioned on another payment method can never match, so only two buckets are scanned.
  const candidates = bucket
    ? [...bucket, ...compiled.always].sort((a, b) => a.order - b.order)
    : compiled.always;

  const patch = new Map<string, Map<string, unknown>>();
  for (const compiledContext of candidates) {
    if (!matches(compiledContext, context)) continue;
    for (const [base, attribute, value] of compiledContext.patch) {
      let attributes = patch.get(base);
      if (!attributes) patch.set(base, (attributes = new Map<string, unknown>()));
      attributes.set(attribute, value);
    }
  }

  const lookup = (base: string, attribute: string) => {
    const name = bare(attribute);
    const patched = patch.get(base);
    if (patched?.has(name)) return { value: patched.get(name) };
    const defaults = compiled.defaults.get(base);
    return defaults?.has(name) ? { value: defaults.get(name) } : undefined;
  };
  return {
    get: (base, attribute) => lookup(base, attribute)?.value,
    has: (base, attribute) => lookup(base, attribute) !== undefined,
    bases: () => compiled.bases,
  };
}
