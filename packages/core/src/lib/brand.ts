// The one place brand types are declared, minted and revealed (doc 30, ADR-053). A brand is a compile-time marker with no
// runtime shape, so a minting function returns its input unchanged. The pattern is the same for every brand:
//   1. `declare const xBrand: unique symbol` and the brand type that carries it;
//   2. a public overload that names the brand and takes the plain value;
//   3. an implementation signature that returns `unknown`, which every brand is assignable to, so no assertion is needed.
// `openpurchase/no-brand-outside-module` rejects a `unique symbol` declared anywhere else.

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
