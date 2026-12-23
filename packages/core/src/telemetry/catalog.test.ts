// Type tests for the shape of telemetry names (doc 04 §8). `typecheck` enforces them; Vitest only runs the file.
import { describe, expectTypeOf, it } from "vitest";

import type { TelemetryCatalog, TelemetryEventName } from "./catalog.js";

type Characters<Text extends string> = Text extends `${infer Head}${infer Tail}`
  ? Head | Characters<Tail>
  : never;

type Split<Name extends string> = Name extends `${infer Head}.${infer Tail}`
  ? [Head, ...Split<Tail>]
  : [Name];

type IsSnakeCase<Word extends string> = Word extends
  "" | `_${string}` | `${string}_` | `${string}__${string}`
  ? false
  : [Characters<Word>] extends [Characters<"abcdefghijklmnopqrstuvwxyz0123456789_">]
    ? true
    : false;

// The names that are not snake_case words joined by dots.
type Malformed<Name extends string> = Name extends Name
  ? false extends IsSnakeCase<Split<Name>[number]>
    ? Name
    : never
  : never;

type Miscounted<Name extends string> = Name extends Name
  ? Split<Name>["length"] extends 2 | 3
    ? never
    : Name
  : never;

type AttributeKey = {
  [Name in TelemetryEventName]: keyof TelemetryCatalog[Name] & string;
}[TelemetryEventName];

describe("TelemetryCatalog names", () => {
  it("has only snake_case or dotted lower-case attribute keys and event names", () => {
    expectTypeOf<Malformed<AttributeKey>>().toBeNever();
    expectTypeOf<Malformed<TelemetryEventName>>().toBeNever();
  });

  it("gives every event two or three segments, apart from OpenTelemetry's `exception`", () => {
    expectTypeOf<Exclude<Miscounted<TelemetryEventName>, "exception">>().toBeNever();
  });

  it("rejects a name of the wrong shape", () => {
    expectTypeOf<
      Malformed<"outsideMethod" | "Error.type" | "a-b" | "a..b" | "a_" | "url.template">
    >().toEqualTypeOf<"outsideMethod" | "Error.type" | "a-b" | "a..b" | "a_">();
    expectTypeOf<Miscounted<"ready" | "a.b.c.d" | "a.b">>().toEqualTypeOf<"ready" | "a.b.c.d">();
  });
});
