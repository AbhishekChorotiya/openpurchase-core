// Tests for the forms engine adapter: E2 waiting, memoisation, country handling and per-type pairs.
import { describe, expect, it } from "vitest";

// The recorded fixture is test data of the forms layer, not part of its public surface.
import fixture from "../field-config/superposition/sdk-config-card.fixtures.json" with { type: "json" };
import { type FieldConfigProvider } from "../forms/types.js";
import { type PaymentMethodList } from "../api/readers/payment-method-list.js";
import { readSdkConfig } from "../api/readers/sdk-config.js";
import { SensitiveIntentPrefill } from "../api/readers/intent-prefill.js";
import { markSensitive } from "../lib/brand.js";
import { anyNumber } from "../lib/matchers.fixtures.js";
import type { Logger } from "../telemetry/logger.js";
import { createV2FieldConfig } from "../field-config/hyperswitch-v2/provider.js";
import {
  BANKOFAMERICA_DEBIT,
  ODD_ROWS,
} from "../field-config/hyperswitch-v2/required-fields.fixtures.js";
import { createFormsEngine, mandateOf } from "./forms-engine.js";
import { createE2FieldConfig, E2_WAIT_MS, SCHEMA_WAIT_MS } from "./e2-field-config.js";
import type { SdkConfigState } from "./sdk-config-slot.js";

const ALL = [
  "Visa",
  "Mastercard",
  "AmericanExpress",
  "Discover",
  "JCB",
  "DinersClub",
  "UnionPay",
  "Interac",
  "CartesBancaires",
];

function configOf() {
  const config = readSdkConfig(fixture, () => undefined);
  if (config === undefined) throw new Error("the recorded config must parse");
  return config;
}

function listOf(
  over: Partial<PaymentMethodList> = {},
  prefill: Record<string, string> = {},
): PaymentMethodList {
  return {
    payment: { id: "pay_1", status: "requires_payment_method", amount: 1, kind: "payment" },
    paymentMethods: [],
    savedPaymentMethods: [],
    savedFunding: new Map(),
    cardNetworksByType: { credit: ALL, debit: ALL },
    prefill: new SensitiveIntentPrefill(new Map(Object.entries(prefill))),
    hasEmail: "email" in prefill,
    intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
    ...over,
  };
}

function setup(
  options: {
    state?: SdkConfigState;
    list?: PaymentMethodList | undefined;
  } = {},
) {
  const config = configOf();
  const waits: number[] = [];
  const logs: { name: string; attributes: unknown }[] = [];
  const logger: Logger = {
    log: (name, attributes) => {
      logs.push({ name, attributes });
    },
    flush: () => undefined,
    destroy: () => undefined,
  };
  let state: SdkConfigState = options.state ?? { status: "ready", config };
  let list = "list" in options ? options.list : listOf();
  const engine = createFormsEngine({
    fieldConfig: createE2FieldConfig({
      slot: {
        whenSettled: (ms) => {
          waits.push(ms);
          return Promise.resolve(state);
        },
      },
    }),
    getList: () => list,
    clock: { now: () => 0 },
    logger,
  });
  return {
    engine,
    config,
    waits,
    logs,
    setState: (next: SdkConfigState) => {
      state = next;
    },
    setList: (next: PaymentMethodList | undefined) => {
      list = next;
    },
  };
}

const request = (over: Record<string, unknown> = {}) => ({
  paymentMethod: "card",
  category: "card",
  kind: "card" as const,
  mandateType: "non_mandate" as const,
  ...over,
});
const ids = (compiled: { schema: { fields: readonly { id: string }[] } }) =>
  compiled.schema.fields.map((field) => field.id);
const compiledLogs = (logs: { name: string }[]) =>
  logs.filter((record) => record.name === "forms.schema_compiled").length;

describe("createFormsEngine", () => {
  it("gives an empty form without a list, for another method, or without a usable E2", async () => {
    const none = setup({ list: undefined });
    expect(ids(await none.engine.compile(request()))).toEqual([]);
    expect(none.waits).toEqual([]);

    const wallet = setup();
    const paypal = { paymentMethod: "paypal", category: "wallet" };
    expect(ids(await wallet.engine.compile(request({ ...paypal, kind: "redirect" })))).toEqual([]);

    for (const state of [
      { status: "pending" },
      { status: "unavailable", reason: "network_offline" },
    ] as const) {
      const { engine, waits } = setup({ state });
      const compiled = await engine.compile(request());
      expect(compiled.schema.fields).toEqual([]);
      expect(compiled.missing).toEqual([]);
      expect(waits).toEqual([E2_WAIT_MS]);
    }
  });

  it("waits longer, and for a reload in flight, for a schema call", async () => {
    const calls: unknown[][] = [];
    const engine = createFormsEngine({
      fieldConfig: createE2FieldConfig({
        slot: {
          whenSettled: (...args) => {
            calls.push(args);
            return Promise.resolve({ status: "pending" });
          },
        },
      }),
      getList: () => listOf(),
      clock: { now: () => 0 },
      logger: { log: () => undefined, flush: () => undefined, destroy: () => undefined },
    });
    await engine.compile(request(), { forSchema: true });
    await engine.compile(request());
    expect(calls).toEqual([[SCHEMA_WAIT_MS, { fresh: true }], [E2_WAIT_MS]]);
  });

  it("evaluates the union of eligible connectors (recorded config): US 9, DE 8, no country asks the state", async () => {
    const { engine } = setup();
    const us = await engine.compile(request({ billingCountry: markSensitive(" us ") }));
    expect(ids(us)).toHaveLength(9);
    expect(ids(us)).toContain("billing.address.state");
    expect(us.schema.dependsOnCountry).toBe("billing.address.country");
    const de = await engine.compile(request({ billingCountry: markSensitive("DE") }));
    expect(ids(de)).toHaveLength(8);
    expect(ids(de)).not.toContain("billing.address.state");
  });

  it("ignores a country outside the config's enum and falls back to the intent's", async () => {
    const { engine } = setup({ list: listOf({}, { "billing.address.country": "de" }) });
    const prefilled = await engine.compile(request());
    expect(ids(prefilled)).not.toContain("billing.address.state");
    // A typed country beats the intent's; "ZZ" is not in the enum, so evaluation runs without a country.
    const bogus = setup();
    const withoutCountry = await bogus.engine.compile(request());
    const zz = await bogus.engine.compile(request({ billingCountry: markSensitive("ZZ") }));
    expect(ids(zz)).toEqual(ids(withoutCountry));
  });

  it("takes the typed country from the values too", async () => {
    const { engine } = setup();
    const compiled = await engine.compile(
      request({ values: markSensitive({ "billing.address.country": "us" }) }),
    );
    expect(ids(compiled)).toContain("billing.address.state");
  });

  it("evaluates per (type, connector) pair: networks of a type that is not offered give no pairs", async () => {
    const both = setup();
    const full = await both.engine.compile(request({ billingCountry: markSensitive("US") }));
    expect(full.schema.fields.length).toBeGreaterThan(0);

    const none = setup({ list: listOf({ cardNetworksByType: {} }) });
    expect((await none.engine.compile(request())).schema.fields).toEqual([]);

    const debitOnly = setup({ list: listOf({ cardNetworksByType: { credit: ALL } }) });
    const saved = await debitOnly.engine.compile(request(), { cardType: "debit" });
    expect(saved.schema.fields).toEqual([]);
    const credit = await debitOnly.engine.compile(request(), { cardType: "credit" });
    expect(credit.schema.fields.length).toBeGreaterThan(0);
  });

  it("memoises the config-only work per config object, country, mandate and pairs", async () => {
    const harness = setup();
    const { engine, logs } = harness;
    const us = request({ billingCountry: markSensitive("US") });
    await engine.compile(us);
    await engine.compile(us);
    await engine.compile({ ...us, values: markSensitive({ email: "a@b.co" }) });
    expect(compiledLogs(logs)).toBe(1);
    await engine.compile(request({ billingCountry: markSensitive("DE") }));
    expect(compiledLogs(logs)).toBe(2);
    await engine.compile({ ...us, mandateType: "mandate" });
    expect(compiledLogs(logs)).toBe(3);
    // A refreshed config is a new object.
    harness.setState({ status: "ready", config: configOf() });
    await engine.compile(us);
    expect(compiledLogs(logs)).toBe(4);
  });

  it("reports counts only", async () => {
    const { engine, logs } = setup();
    await engine.compile(request());
    const diagnostics = logs.find((record) => record.name === "forms.cac_diagnostics");
    expect(diagnostics?.attributes).toEqual({
      unsupported_conditions: anyNumber(),
      non_regular_dimensions: 0,
      options_conflicts: anyNumber(),
      dropped_countries: anyNumber(),
      dropped_regexes: anyNumber(),
      rejected_targets: anyNumber(),
    });
  });

  it("hides prefilled fields and keeps the value as implicit", async () => {
    const { engine } = setup({
      list: listOf({}, { "billing.email": "a@b.co", "billing.address.country": "US" }),
    });
    const compiled = await engine.compile(request());
    expect(ids(compiled)).not.toContain("email");
    expect(compiled.targets.has("email")).toBe(true);
  });
});

describe("mandateOf", () => {
  it.each([
    ["payment", "non_mandate"],
    ["payment-and-save", "mandate"],
    ["setup", "mandate"],
    ["recurring", "non_mandate"],
  ] as const)("%s -> %s", (kind, expected) => {
    const list = listOf({
      payment: { id: "p", status: "requires_payment_method", amount: 1, kind },
    });
    expect(mandateOf(list)).toBe(expected);
  });
});

describe("createFormsEngine with an injected provider", () => {
  it("plans whatever the provider returns, once per config object", async () => {
    const config = configOf();
    const requests: unknown[] = [];
    let built = 0;
    const engine = createFormsEngine({
      fieldConfig: createE2FieldConfig({
        slot: { whenSettled: () => Promise.resolve({ status: "ready", config }) },
        createFieldConfig: () => {
          built += 1;
          return {
            id: "fake",
            fieldsFor: (req) => {
              requests.push(req);
              return {
                specs: [
                  {
                    id: "billing.address.city",
                    kind: "text",
                    target: { path: ["payment_method_data", "billing", "address", "city"] },
                    order: 1,
                    shouldRenderWhenPrefilled: false,
                    rules: [{ rule: "required" }],
                    maxLength: 50,
                    label: { text: "City" },
                  },
                ],
                diagnostics: {
                  rejectedTargets: 0,
                  droppedRegexes: 0,
                  optionsConflicts: 0,
                  providerCounts: {},
                },
                events: [],
                isCached: false,
              };
            },
          };
        },
      }),
      getList: () => listOf({}, { email: "a@example.com" }),
      clock: { now: () => 0 },
      logger: { log: () => undefined, flush: () => undefined, destroy: () => undefined },
    });
    const first = await engine.compile(request());
    await engine.compile(request());
    expect(ids(first)).toEqual(["billing.address.city"]);
    expect(built).toBe(1);
    expect(requests[0]).toMatchObject({ paymentMethod: "card", intentHasEmail: true });
  });

  it("passes the provider's countryChangesResult on, logs rejected targets and keeps the telemetry names", async () => {
    const config = configOf();
    const logs: { name: string; attributes: unknown }[] = [];
    const engine = createFormsEngine({
      fieldConfig: createE2FieldConfig({
        slot: { whenSettled: () => Promise.resolve({ status: "ready", config }) },
        createFieldConfig: () => ({
          id: "fake",
          fieldsFor: () => ({
            specs: [
              {
                id: "billing.address.city",
                kind: "text",
                target: { path: ["payment_method_data", "billing", "address", "city"] },
                order: 1,
                shouldRenderWhenPrefilled: false,
                rules: [{ rule: "required" }],
                maxLength: 50,
                label: { text: "City" },
              },
              {
                id: "amount",
                kind: "text",
                target: { path: ["amount"] },
                order: 2,
                shouldRenderWhenPrefilled: false,
                rules: [{ rule: "required" }],
                maxLength: 50,
                label: { text: "Amount" },
              },
            ],
            diagnostics: {
              rejectedTargets: 0,
              droppedRegexes: 0,
              optionsConflicts: 0,
              providerCounts: { unsupportedConditions: 3, droppedCountries: 2 },
            },
            events: [],
            isCached: false,
            isCountrySensitive: true,
          }),
        }),
      }),
      getList: () => listOf(),
      clock: { now: () => 0 },
      logger: {
        log: (name, attributes) => {
          logs.push({ name, attributes });
        },
        flush: () => undefined,
        destroy: () => undefined,
      },
    });
    const form = await engine.compile(request());
    // No country field is visible, yet the provider says the country changes its answer.
    expect(ids(form)).toEqual(["billing.address.city"]);
    expect(form.schema.dependsOnCountry).toBe("billing.address.country");
    expect(
      logs.filter((record) => record.name === "forms.target_rejected").map((r) => r.attributes),
    ).toEqual([{ id: "amount" }]);
    expect(logs.find((record) => record.name === "forms.cac_diagnostics")?.attributes).toEqual({
      unsupported_conditions: 3,
      non_regular_dimensions: 0,
      options_conflicts: 0,
      dropped_countries: 2,
      dropped_regexes: 0,
      rejected_targets: 1,
    });
  });

  it("compiles a v2 form from required_fields and logs only the count of rows it dropped", async () => {
    const logs: { name: string; attributes: unknown }[] = [];
    const provider = createV2FieldConfig([
      { ...BANKOFAMERICA_DEBIT, paths: [...BANKOFAMERICA_DEBIT.paths, ...ODD_ROWS] },
    ]);
    const engine = createFormsEngine({
      fieldConfig: () => Promise.resolve(provider),
      getList: () => listOf(),
      clock: { now: () => 0 },
      logger: {
        log: (name, attributes) => {
          logs.push({ name, attributes });
        },
        flush: () => undefined,
        destroy: () => undefined,
      },
    });
    const form = await engine.compile(request());
    expect(ids(form)).toContain("email");
    expect(logs.find((record) => record.name === "forms.v2_rows_dropped")?.attributes).toEqual({
      count: ODD_ROWS.length,
    });
  });

  it("logs forms.compile_failed (exception type only) and gives an empty form when compile throws", async () => {
    const config = configOf();
    const logs: { name: string; attributes: unknown }[] = [];
    const engine = createFormsEngine({
      fieldConfig: createE2FieldConfig({
        slot: { whenSettled: () => Promise.resolve({ status: "ready", config }) },
        createFieldConfig: () => ({
          id: "broken",
          fieldsFor: () => {
            throw new TypeError("SENTINEL-secret-detail");
          },
        }),
      }),
      getList: () => listOf(),
      clock: { now: () => 0 },
      logger: {
        log: (name, attributes) => {
          logs.push({ name, attributes });
        },
        flush: () => undefined,
        destroy: () => undefined,
      },
    });
    const form = await engine.compile(request());
    expect(ids(form)).toEqual([]);
    expect(form.missing).toEqual([]);
    const failed = logs.filter((record) => record.name === "forms.compile_failed");
    expect(failed).toHaveLength(1);
    expect(JSON.stringify(failed)).not.toContain("SENTINEL");
    expect(JSON.stringify(failed)).toContain("TypeError");
  });

  it("reads hasEmail from the list, not from the prefill, and gives an empty form after dispose", async () => {
    const config = configOf();
    const requests: { intentHasEmail: boolean }[] = [];
    const list = listOf({ hasEmail: true });
    list.prefill.clear();
    let built = 0;
    const engine = createFormsEngine({
      fieldConfig: createE2FieldConfig({
        slot: { whenSettled: () => Promise.resolve({ status: "ready", config }) },
        createFieldConfig: () => {
          built += 1;
          return {
            id: "fake",
            fieldsFor: (req) => {
              requests.push(req);
              return {
                specs: [],
                diagnostics: zeroDiagnostics,
                events: [],
                isCached: false,
              };
            },
          };
        },
      }),
      getList: () => list,
      clock: { now: () => 0 },
      logger: { log: () => undefined, flush: () => undefined, destroy: () => undefined },
    });
    await engine.compile(request());
    expect(requests[0]?.intentHasEmail).toBe(true);
    engine.dispose();
    const after = await engine.compile(request());
    expect(ids(after)).toEqual([]);
    expect(built).toBe(1);
    expect(requests).toHaveLength(1);
  });
});

describe("createFormsEngine for a registry method", () => {
  const ideal = {
    type: "ideal",
    category: "bank_redirect",
    kind: "redirect",
    banks: ["ing", "bunq"],
    saveSupport: "no",
    experience: ["redirect"],
  } as const;
  const method = { paymentMethod: "ideal", category: "bank_redirect", kind: "redirect" };

  function recording(list: PaymentMethodList | undefined) {
    const requests: Parameters<FieldConfigProvider["fieldsFor"]>[0][] = [];
    const engine = createFormsEngine({
      fieldConfig: createE2FieldConfig({
        slot: { whenSettled: () => Promise.resolve({ status: "ready", config: configOf() }) },
        createFieldConfig: () => ({
          id: "fake",
          fieldsFor: (req) => {
            requests.push(req);
            return { specs: [], diagnostics: zeroDiagnostics, events: [], isCached: false };
          },
        }),
      }),
      getList: () => list,
      clock: { now: () => 0 },
      logger: { log: () => undefined, flush: () => undefined, destroy: () => undefined },
    });
    return { engine, requests };
  }

  it("asks the provider with the registry row's dimensions, experience and the payment's banks", async () => {
    const { engine, requests } = recording(listOf({ paymentMethods: [ideal] }));
    const compiled = await engine.compile(request(method));
    expect(requests).toMatchObject([
      {
        paymentMethod: "ideal",
        category: "bank_redirect",
        experience: "redirect_to_url",
        banks: ["ing", "bunq"],
        dimensions: { paymentMethod: "BankRedirect", paymentMethodType: "Ideal" },
      },
    ]);
    expect(compiled.schema).toMatchObject({
      paymentMethodType: "ideal",
      requiresCardFields: false,
    });
  });

  it("tells PayPal's redirect from its button by the kind the request names", async () => {
    const paypal = {
      type: "paypal",
      category: "wallet",
      kind: "redirect",
      saveSupport: "no",
      experience: ["redirect", "sdk"],
    } as const;
    const { engine, requests } = recording(listOf({ paymentMethods: [paypal] }));
    const base = { paymentMethod: "paypal", category: "wallet" };
    await engine.compile(request({ ...base, kind: "redirect" }));
    await engine.compile(request({ ...base, kind: "wallet" }));
    expect(requests.map(({ kind, experience }) => [kind, experience])).toEqual([
      ["redirect", "redirect_to_url"],
      ["wallet", "invoke_sdk_client"],
    ]);
    // Both rows are the field config's `Wallet` / `Paypal`.
    expect(requests[1]?.dimensions).toEqual(requests[0]?.dimensions);
  });

  it("compiles a wallet listed as a wallet, so its form is not empty", async () => {
    const googlePay = {
      type: "google_pay",
      category: "wallet",
      kind: "wallet",
      saveSupport: "no",
      experience: ["sdk"],
    } as const;
    const { engine, requests } = recording(listOf({ paymentMethods: [googlePay] }));
    await engine.compile(
      request({ paymentMethod: "google_pay", category: "wallet", kind: "wallet" }),
    );
    expect(requests).toMatchObject([
      {
        kind: "wallet",
        experience: "invoke_sdk_client",
        dimensions: { paymentMethod: "Wallet", paymentMethodType: "GooglePay" },
      },
    ]);
  });

  it("looks a row up in the table of its kind only, never by the name alone", async () => {
    const { engine, requests } = recording(listOf({ paymentMethods: [ideal] }));
    for (const kind of ["wallet", "unsupported"])
      await engine.compile(request({ ...method, kind }));
    expect(requests).toEqual([]);
  });

  it("asks the card with no dimensions and no banks", async () => {
    const { engine, requests } = recording(listOf({ paymentMethods: [ideal] }));
    await engine.compile(request());
    expect(requests[0]).toMatchObject({
      category: "card",
      kind: "card",
      dimensions: undefined,
      banks: [],
    });
  });

  it("gives an empty form, without asking E2, for a method the list lacks or the registry does not hold", async () => {
    const unlisted = recording(listOf());
    expect(ids(await unlisted.engine.compile(request(method)))).toEqual([]);
    const unknown = recording(listOf({ paymentMethods: [{ ...ideal, type: "blik" }] }));
    const compiled = await unknown.engine.compile(
      request({ paymentMethod: "blik", category: "bank_redirect", kind: "redirect" }),
    );
    expect(compiled.schema.requiresCardFields).toBe(false);
    // Another category's row of the same type name is not the method either.
    await unlisted.engine.compile(
      request({ paymentMethod: "ideal", category: "wallet", kind: "redirect" }),
    );
    expect([...unlisted.requests, ...unknown.requests]).toEqual([]);
  });

  it("logs the selected type with the compiled form", async () => {
    const logs: { name: string; attributes: unknown }[] = [];
    const engine = createFormsEngine({
      fieldConfig: createE2FieldConfig({
        slot: { whenSettled: () => Promise.resolve({ status: "ready", config: configOf() }) },
        createFieldConfig: () => ({
          id: "fake",
          fieldsFor: () => ({
            specs: [],
            diagnostics: zeroDiagnostics,
            events: [],
            isCached: false,
          }),
        }),
      }),
      getList: () => listOf({ paymentMethods: [ideal] }),
      clock: { now: () => 0 },
      logger: {
        log: (name, attributes) => {
          logs.push({ name, attributes });
        },
        flush: () => undefined,
        destroy: () => undefined,
      },
    });
    await engine.compile(request(method));
    expect(logs.find((log) => log.name === "forms.schema_compiled")?.attributes).toMatchObject({
      "openpurchase.payment_method.type": "ideal",
    });
  });
});

const zeroDiagnostics = {
  rejectedTargets: 0,
  droppedRegexes: 0,
  optionsConflicts: 0,
  providerCounts: {},
};
