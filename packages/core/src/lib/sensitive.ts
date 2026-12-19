// Compile-time marker for values that must never leave the SDK unredacted.
declare const sensitiveBrand: unique symbol;

// SECURITY: sensitive values must never reach the host page, telemetry, errors, URLs or storage.
export interface Sensitive<T> {
  readonly [sensitiveBrand]: T;
}

// A brand has no runtime shape. The public signature names it; the implementation signature returns `unknown`, which every brand is assignable to, so no assertion is needed.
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
