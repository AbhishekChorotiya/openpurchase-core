// The one place brand types are declared, minted and revealed (doc 30, ADR-053). A brand is a compile-time marker with no
// runtime shape, so a minting function returns its input unchanged. The pattern is the same for every brand:
//   1. `declare const xBrand: unique symbol` and the brand type that carries it;
//   2. a public overload that names the brand and takes the plain value;
//   3. an implementation signature that returns `unknown`, which every brand is assignable to, so no assertion is needed.
// `openpurchase/no-brand-outside-module` rejects a `unique symbol` declared anywhere else, and an overload whose
// implementation signature returns `unknown` (the minting trick), so overload minting exists only here. `checked` below
// is the same trick for message schemas: it claims a public type for a schema and is checked at compile time.

import type * as z from "zod/mini";

declare const sensitiveBrand: unique symbol;
declare const safeBrand: unique symbol;
declare const secureFieldRefBrand: unique symbol;
declare const merchantSessionBrand: unique symbol;

// SECURITY: sensitive values must never reach the host page, telemetry, errors, URLs or storage.
export interface Sensitive<T> {
  readonly [sensitiveBrand]: T;
}

export function markSensitive<T>(value: T): Sensitive<T>;
export function markSensitive(value: unknown): unknown {
  return value;
}

// SECURITY: call only where the value leaves the SDK on purpose, e.g. the backend request.
export function revealSensitive<T>(value: Sensitive<T>): T;
export function revealSensitive(value: unknown): unknown {
  return value;
}

export type NoSensitive<T> = true extends ContainsSensitive<T> ? never : T;

type ContainsSensitive<T> =
  T extends Sensitive<unknown>
    ? true
    : T extends (...args: never[]) => unknown
      ? false
      : // Arrays by element: a mapped array type keeps `length: number`, which is not `false`.
        T extends readonly (infer Item)[]
        ? ContainsSensitive<Item>
        : T extends object
          ? { [K in keyof T]-?: ContainsSensitive<T[K]> }[keyof T] extends false
            ? false
            : true
          : false;

// A string cleared for telemetry attributes. Only `telemetry/safe-string.ts` calls `mintSafeString`, after redaction.
export type SafeString = string & { readonly [safeBrand]: true };

export function mintSafeString(value: string): SafeString;
export function mintSafeString(value: unknown): unknown {
  return value;
}

// Names one mounted element for the provider. The platform layer creates it from whatever identifies
// the element there (a frame id on web), so core never sees that identifier.
export type SecureFieldRef = string & { readonly [secureFieldRefBrand]: true };

export function toSecureFieldRef(value: string): SecureFieldRef;
export function toSecureFieldRef(value: unknown): unknown {
  return value;
}

/**
 * Apple's merchant session, a vendor blob the backend passes through and the wallet page hands to
 * `completeMerchantValidation` unread. Only the Apple Pay reader mints one, after it checked the blob is a usable session.
 */
export type AppleMerchantSession = Readonly<Record<string, unknown>> & {
  readonly [merchantSessionBrand]: true;
};

export function mintMerchantSession(value: Readonly<Record<string, unknown>>): AppleMerchantSession;
export function mintMerchantSession(value: unknown): unknown {
  return value;
}

// Type-only drift guard for schemas widened to a hand-written public type: `T` is the public type; a `Sensitive` brand, which zod cannot express, is compared as its plain value. The schema's output must be assignable to `T` with string unions widened to `string` (the schema keeps open unions open), and `T` without `readonly` to the schema's input; otherwise the type is `{ __schemaMismatch: T }`, which no schema slot accepts, so the drift fails to compile where the schema is used (`never` would not, since a cast to it is legal and it is assignable to anything).
type Deep<T, Widen extends boolean> =
  T extends Sensitive<infer V>
    ? Deep<V, Widen>
    : T extends string
      ? Widen extends true
        ? string
        : T
      : T extends readonly (infer E)[]
        ? Deep<E, Widen>[]
        : T extends object
          ? { -readonly [K in keyof T]: Deep<T[K], Widen> }
          : T;

export type Checked<T, S extends z.ZodMiniType> = [z.output<S>] extends [Deep<T, true>]
  ? [Deep<T, false>] extends [z.input<S>]
    ? z.ZodMiniType<T, T>
    : { __schemaMismatch: T }
  : { __schemaMismatch: T };

/** Identity at runtime; `checked<T>()(shape)` types the schema as `T`, or as a non-schema when it drifts from `T`. */
export function checked<T>() {
  function check<S extends z.ZodMiniType>(shape: S): Checked<T, S>;
  function check(shape: unknown): unknown {
    return shape;
  }
  return check;
}
