// Tests for CAC compile and evaluate: strict match, priority order, replace, unsupported conditions.
import { describe, expect, it } from "vitest";

import type { RawCacConfig } from "../types.js";
import { compileCac } from "./compile.js";
import { evaluateCac } from "./evaluate.js";

const REQUIRED = "dynamic_fields.billing.address.city._is_required";
const LABEL = "dynamic_fields.billing.address.city._label";

function raw(
  partial: Omit<Partial<RawCacConfig>, "contexts"> & { contexts: unknown[] },
): RawCacConfig {
  return {
    overrides: {},
    default_configs: { [REQUIRED]: false, [LABEL]: "City" },
    dimensionEnums: {},
    ...partial,
  } as RawCacConfig;
}

const required = (config: RawCacConfig, ctx: Record<string, string | boolean | number>) =>
  evaluateCac(compileCac(config), ctx).get("billing.address.city", "_is_required");

describe("compileCac", () => {
  it("splits keys on the last ._ and ignores checkout_sdk keys", () => {
    const compiled = compileCac(
      raw({
        contexts: [],
        default_configs: {
          "dynamic_fields.a._b._is_required": true,
          "checkout_sdk.x._y": 1,
          "dynamic_fields.noattr": 1,
        },
      }),
    );
    expect(compiled.bases).toEqual(["a._b"]);
    expect(compiled.diagnostics.ignoredKeys).toBe(1);
  });

  it("skips malformed contexts and counts unsupported conditions and missing overrides", () => {
    const compiled = compileCac(
      raw({
        contexts: [
          null,
          { condition: {}, override_with_keys: [], priority: "x" },
          { condition: { country: ["US"] }, override_with_keys: [], priority: 1 },
          { condition: { country: null }, override_with_keys: [], priority: 1 },
          { condition: {}, override_with_keys: ["nope"], priority: 1 },
        ],
      }),
    );
    expect(compiled.diagnostics).toMatchObject({
      skippedContexts: 2,
      unsupportedConditions: 2,
      missingOverrides: 1,
    });
  });

  it("ignores override keys absent from the defaults and counts them", () => {
    const compiled = compileCac(
      raw({
        contexts: [{ condition: {}, override_with_keys: ["o"], priority: 1 }],
        overrides: { o: { "dynamic_fields.zzz._is_required": true, [REQUIRED]: true } },
      }),
    );
    expect(compiled.diagnostics.unknownOverrideKeys).toBe(1);
    expect(evaluateCac(compiled, {}).has("zzz", "_is_required")).toBe(false);
    expect(evaluateCac(compiled, {}).get("billing.address.city", "is_required")).toBe(true);
  });

  it("reads the country enum and the adapter's non-regular count", () => {
    const compiled = compileCac({
      ...raw({ contexts: [], dimensionEnums: { country: ["US", "DE"] } }),
      nonRegularDimensions: 2,
    });
    expect(compiled.countryEnum).toEqual(["US", "DE"]);
    expect(compiled.diagnostics.nonRegularDimensions).toBe(2);
  });

  it("tolerates garbage input without throwing", () => {
    const garbage = JSON.parse(
      '{"contexts":1,"overrides":2,"default_configs":3,"dimensionEnums":4}',
    ) as RawCacConfig;
    expect(() => compileCac(garbage)).not.toThrow();
  });
});

describe("evaluateCac", () => {
  const ctxA = { condition: { connector: "a" }, override_with_keys: ["on"], priority: 5 };
  const overrides = { on: { [REQUIRED]: true }, off: { [REQUIRED]: false } };

  it("matches strictly: an absent dimension never matches", () => {
    const config = raw({ contexts: [ctxA], overrides });
    expect(required(config, { connector: "a" })).toBe(true);
    expect(required(config, { connector: "b" })).toBe(false);
    expect(required(config, {})).toBe(false);
    expect(required(config, { connector: "A" })).toBe(false);
  });

  it("does not treat number, string and boolean as equal", () => {
    const config = raw({
      contexts: [{ condition: { n: 1, f: true }, override_with_keys: ["on"], priority: 1 }],
      overrides,
    });
    expect(required(config, { n: 1, f: true })).toBe(true);
    expect(required(config, { n: "1", f: true })).toBe(false);
    expect(required(config, { n: 1, f: "true" })).toBe(false);
  });

  it("requires every condition dimension to match", () => {
    const config = raw({
      contexts: [
        { condition: { connector: "a", country: "US" }, override_with_keys: ["on"], priority: 1 },
      ],
      overrides,
    });
    expect(required(config, { connector: "a", country: "US" })).toBe(true);
    expect(required(config, { connector: "a", country: "DE" })).toBe(false);
    expect(required(config, { connector: "a" })).toBe(false);
  });

  it("applies contexts by ascending priority, not array order (higher priority wins)", () => {
    const config = raw({
      contexts: [
        { condition: { c: 1 }, override_with_keys: ["off"], priority: 10 },
        { condition: { c: 1 }, override_with_keys: ["on"], priority: 3 },
      ],
      overrides,
    });
    expect(required(config, { c: 1 })).toBe(false);
  });

  it("breaks priority ties by array order, last wins", () => {
    const config = raw({
      contexts: [
        { condition: { c: 1 }, override_with_keys: ["on"], priority: 3 },
        { condition: { c: 1 }, override_with_keys: ["off"], priority: 3 },
      ],
      overrides,
    });
    expect(required(config, { c: 1 })).toBe(false);
  });

  it("orders across the payment_method bucket and the always bucket", () => {
    const config = raw({
      contexts: [
        { condition: { payment_method: "Card" }, override_with_keys: ["on"], priority: 9 },
        { condition: {}, override_with_keys: ["off"], priority: 1 },
        { condition: { payment_method: "Wallet" }, override_with_keys: ["off"], priority: 20 },
      ],
      overrides,
    });
    expect(required(config, { payment_method: "Card" })).toBe(true);
    expect(required(config, { payment_method: "Wallet" })).toBe(false);
    expect(required(config, {})).toBe(false);
  });

  it("replaces per key and leaves other keys at their defaults", () => {
    const config = raw({
      contexts: [{ condition: {}, override_with_keys: ["o"], priority: 1 }],
      overrides: { o: { [REQUIRED]: true } },
    });
    const fields = evaluateCac(compileCac(config), {});
    expect(fields.get("billing.address.city", "_is_required")).toBe(true);
    expect(fields.get("billing.address.city", "label")).toBe("City");
  });

  it("replaces arrays instead of merging them", () => {
    const key = "dynamic_fields.billing.address.country._dropdown_options";
    const config = raw({
      default_configs: { [key]: ["US", "DE", "FR"] },
      contexts: [{ condition: {}, override_with_keys: ["o"], priority: 1 }],
      overrides: { o: { [key]: ["NL"] } },
    });
    expect(
      evaluateCac(compileCac(config), {}).get("billing.address.country", "dropdown_options"),
    ).toEqual(["NL"]);
  });

  it("never matches a context with an unsupported condition", () => {
    const config = raw({
      contexts: [{ condition: { country: ["US"] }, override_with_keys: ["on"], priority: 1 }],
      overrides,
    });
    expect(required(config, { country: "US" })).toBe(false);
    const arrayValue = JSON.parse('{"country":["US"]}') as Record<string, string>;
    expect(required(config, arrayValue)).toBe(false);
  });

  it("does not leak between evaluations and ignores prototype keys", () => {
    const compiled = compileCac(
      raw({
        contexts: [{ condition: { c: 1 }, override_with_keys: ["on"], priority: 1 }],
        overrides,
      }),
    );
    expect(evaluateCac(compiled, { c: 1 }).get("billing.address.city", "_is_required")).toBe(true);
    expect(evaluateCac(compiled, {}).get("billing.address.city", "_is_required")).toBe(false);
    const fields = evaluateCac(compiled, { __proto__: 1 });
    expect(fields.get("__proto__", "_is_required")).toBeUndefined();
    expect(fields.get("constructor", "x")).toBeUndefined();
  });
});
