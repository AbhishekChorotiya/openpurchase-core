// Narrowing helpers: turn a wider value into a narrower type with a runtime check, never an assertion (ADR-043).

// A string that is one of the declared values: `isOneOf(CARD_BRANDS, text)` narrows `text` to the union.
export function isOneOf<Value extends string>(
  list: readonly Value[],
  value: string,
): value is Value {
  return list.some((item) => item === value);
}

// A plain object or class instance (not an array), so its properties can be read by name and checked one by one.
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Reads an own property of a record, never one inherited from a prototype.
export function ownProperty(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

// The keys of an object literal as its key union (`Object.keys` returns `string[]`).
export function typedKeys<Shape extends object>(object: Shape): (keyof Shape & string)[] {
  return Object.keys(object).filter((key): key is keyof Shape & string => key in object);
}

export function assertKeys<Key extends string, Value>(
  record: Record<string, Value>,
  keys: readonly Key[],
): asserts record is Record<Key, Value> {
  const missing = keys.filter((key) => !Object.hasOwn(record, key));
  if (missing.length > 0) throw new Error(`Missing keys: ${missing.join(", ")}`);
}

// One entry per key of a closed list; throws when the builder leaves a key out (`Object.fromEntries` returns a string index).
export function recordFromKeys<Key extends string, Value>(
  keys: readonly Key[],
  entries: Iterable<readonly [string, Value]>,
): Record<Key, Value> {
  const record = Object.fromEntries(entries);
  assertKeys(record, keys);
  return record;
}
