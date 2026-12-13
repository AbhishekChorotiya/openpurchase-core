// E1 intent prefill: customer details the merchant put on the payment, flattened to dotted paths for the form engine.
import { markSensitive, type Sensitive } from "../../lib/sensitive.js";
import type { PaymentMethodListIntentDataWire } from "../wire/client-payment-methods-list.js";

const ROOTS = ["billing", "shipping", "email", "phone", "name"] as const;
const MAX_ENTRIES = 64;
const MAX_VALUE_LENGTH = 512;
const MAX_DEPTH = 4;
const SEGMENT = /^[A-Za-z0-9_]{1,64}$/;
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

// SECURITY: holds customer PII (names, addresses, email, phone). The private map keeps it out of JSON.stringify, spreads,
// Object.entries and console dumps. Values come out only as `Sensitive<string>`; never log, snapshot or send a value.
// The session clears it on destroy and on a terminal payment status, and replaces it on refresh.
export class SensitiveIntentPrefill {
  readonly #entries: Map<string, string>;

  constructor(entries: ReadonlyMap<string, string> = new Map()) {
    this.#entries = new Map(entries);
  }

  get(path: string): Sensitive<string> | undefined {
    const value = this.#entries.get(path);
    return value === undefined ? undefined : markSensitive(value);
  }

  has(path: string): boolean {
    return this.#entries.has(path);
  }

  get size(): number {
    return this.#entries.size;
  }

  clear(): void {
    this.#entries.clear();
  }

  toJSON(): string {
    return "[redacted]";
  }

  toString(): string {
    return "[redacted]";
  }
}

// Keeps only allowlisted roots, string leaves, non-empty (after trim), at most 512 characters, at most 64 entries.
// Anything else (numbers, arrays, nulls, odd keys) is skipped silently: prefill is a convenience, never a failure.
export function readIntentPrefill(intent: PaymentMethodListIntentDataWire): SensitiveIntentPrefill {
  const entries = new Map<string, string>();
  for (const root of ROOTS) collect(intent[root], root, 1, entries);
  return new SensitiveIntentPrefill(entries);
}

function collect(node: unknown, path: string, depth: number, entries: Map<string, string>): void {
  if (entries.size >= MAX_ENTRIES || depth > MAX_DEPTH) return;
  if (typeof node === "string") {
    if (node.trim() !== "" && node.length <= MAX_VALUE_LENGTH) entries.set(path, node);
    return;
  }
  if (depth > MAX_DEPTH || typeof node !== "object" || node === null || Array.isArray(node)) return;
  for (const [key, child] of Object.entries(node)) {
    if (FORBIDDEN_SEGMENTS.has(key) || !SEGMENT.test(key)) continue;
    collect(child, `${path}.${key}`, depth + 1, entries);
  }
}
