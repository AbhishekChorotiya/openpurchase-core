// SECURITY: compile-time guard rejecting `Sensitive` values from telemetry attributes.
import type { Sensitive } from "../lib/sensitive.js";
import type { TelemetryCatalog, TelemetryEventName } from "./catalog.js";
import { redactString } from "./redact.js";

declare const safeBrand: unique symbol;

export type SafeString = string & { readonly [safeBrand]: true };

// Intersecting with this rejects `Sensitive<T>`: its brand key would have to be `never`.
type NotSensitive = { readonly [Key in keyof Sensitive<object>]?: never };

// SECURITY: every call is a place where free text enters telemetry; review it's an identifier/enum, never form data.
// The brand has no runtime shape: the implementation signature returns the plain `string` the brand is built on.
export function safe(value: string & NotSensitive): SafeString;
export function safe(value: string): string {
  return redactString(value);
}

// Plain `string` attributes need a SafeString; literal unions, numbers and booleans pass as is.
type SafeValue<T> = string extends T
  ? SafeString
  : T extends readonly (infer Item)[]
    ? readonly SafeValue<Item>[]
    : T & NotSensitive;

export type SafeAttributes<Name extends TelemetryEventName> = {
  readonly [Key in keyof TelemetryCatalog[Name]]: SafeValue<TelemetryCatalog[Name][Key]>;
};
