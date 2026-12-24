// Opaque redacting holders for values the form engine keeps (docs 24 and 28): prefilled, hidden or default values and
// the values of a confirm write. The data sits in a private field, so logging, JSON, snapshots and string conversion
// can never print it. SECURITY: call `reveal` only where the value is written to the confirm body or validated.
import type { PlannedFieldId } from "./form-contracts.js";

const REDACTED = "[redacted]";

/** One sensitive string. */
export class SealedValue {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toJSON(): string {
    return REDACTED;
  }

  toString(): string {
    return REDACTED;
  }
}

/** Sensitive strings by field id (own entries only; no prototype chain). */
export class SealedValues {
  readonly #entries: ReadonlyMap<PlannedFieldId, string>;

  constructor(entries: Iterable<readonly [PlannedFieldId, string]> = []) {
    this.#entries = new Map(entries);
  }

  /** The value of an own entry, or `undefined`. */
  reveal(id: PlannedFieldId): string | undefined {
    return this.#entries.get(id);
  }

  has(id: PlannedFieldId): boolean {
    return this.#entries.has(id);
  }

  /** Field ids only (config data, not values). */
  ids(): readonly PlannedFieldId[] {
    return [...this.#entries.keys()];
  }

  get size(): number {
    return this.#entries.size;
  }

  toJSON(): string {
    return REDACTED;
  }

  toString(): string {
    return REDACTED;
  }
}
