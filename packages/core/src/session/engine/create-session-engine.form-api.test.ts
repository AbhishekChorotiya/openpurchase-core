// The headless form calls inside a real session engine over a fake HttpPort: schema, validation, state checks.
import { describe, expect, it } from "vitest";

// The recorded fixture is test data of the forms layer, not part of its public surface.
import fixture from "../../field-config/superposition/sdk-config-card.fixtures.json" with { type: "json" };
import {
  APPLE_PAY_ROW,
  GOOGLE_PAY_ROW,
  PAYPAL_ROW,
  REDIRECT_ROWS,
  type RedirectRow,
  type WalletRow,
} from "../../api/methods/registry.js";
import type { CardFunding } from "../../domain/card/card-funding.js";
import { revealSensitive } from "../../lib/brand.js";
import { readPaymentMethodList } from "../../api/readers/payment-method-list.js";
import { spec, ZERO_DIAGNOSTICS } from "../../forms/forms.fixtures.js";
import { planForm } from "../../forms/plan.js";
import type { CompiledForm, FieldScope } from "../../forms/form-contracts.js";
import type { SessionState } from "../../public/payment-session.js";
import { createFormApi, type FormApi } from "../form-bridge/form-api.js";
import type { FormsEngine } from "../form-bridge/forms-engine.js";
import { e1Body, e2Body, json } from "../form-bridge/e1-e2-bodies.fixtures.js";
import { startEngine } from "./create-session-engine.fixtures.js";

// Keyed by the row's type, so a wallet added to `WalletRow` does not compile until it has a case here.
const WALLET_ROWS = Object.values({
  google_pay: GOOGLE_PAY_ROW,
  apple_pay: APPLE_PAY_ROW,
  paypal: PAYPAL_ROW,
} satisfies Record<WalletRow["type"], WalletRow>);

const SENTINEL = "SENTINEL_PREFILL_7f3a";
const saved = {
  payment_token: "token_1",
  payment_method: "card",
  payment_method_type: "credit",
  default_payment_method_set: false,
  requires_cvv: false,
  payment_method_data: {
    card: { last4_digits: "4242", expiry_month: "12", expiry_year: "2030", card_network: "Visa" },
  },
};
const ids = (schema: { fields: readonly { id: string }[] }) => schema.fields.map((f) => f.id);
const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

describe("formSchema", () => {
  it("lists the fields of the recorded config, complete, and asks no new request", async () => {
    const { engine, requests, e2Requests } = await startEngine();
    const before = requests.length;
    const schema = await engine.formSchema({ paymentMethodType: "card" });
    expect(schema).toMatchObject({
      version: 1,
      paymentMethodType: "card",
      requiresCardFields: true,
      complete: true,
      dependsOnCountry: "billing.address.country",
    });
    expect(ids(schema)).toContain("billing.address.first_name");
    await engine.formSchema({ paymentMethodType: "card" });
    expect(requests).toHaveLength(before);
    expect(e2Requests).toHaveLength(1);
    engine.destroy();
  });

  it("is incomplete without a usable E2, and never throws for it", async () => {
    const { engine } = await startEngine({ e2: json(500, {}) });
    const schema = await engine.formSchema({ paymentMethodType: "card" });
    expect(schema).toMatchObject({ complete: false, fields: [] });
    engine.destroy();
  });

  it("waits for a slow E2 and then answers complete", async () => {
    let release: (value: ReturnType<typeof json>) => void = () => undefined;
    const e2 = new Promise<ReturnType<typeof json>>((resolve) => {
      release = resolve;
    });
    const { engine } = await startEngine({ e2 });
    const pending = engine.formSchema({ paymentMethodType: "card" });
    await flush();
    release(json(200, e2Body("cybersource")));
    const schema = await pending;
    expect(schema.complete).toBe(true);
    expect(schema.fields.length).toBeGreaterThan(0);
    engine.destroy();
  });

  it("throws session_destroyed when the session is destroyed during the wait", async () => {
    const e2 = new Promise<ReturnType<typeof json>>(() => undefined);
    const { engine } = await startEngine({ e2 });
    const pending = engine.formSchema({ paymentMethodType: "card" });
    await flush();
    engine.destroy();
    await expect(pending).rejects.toMatchObject({ code: "session_destroyed" });
    await expect(
      engine.validateForm({ paymentMethodType: "card", values: {} }),
    ).rejects.toMatchObject({
      code: "session_destroyed",
    });
  });

  it("gives an empty, complete schema once the payment is completed", async () => {
    // No connector, so no required field: the confirm completes.
    const { engine } = await startEngine({ e2: json(200, e2Body()) });
    await engine.confirm();
    expect(engine.snapshot.getState().state).toBe("completed");
    expect(await engine.formSchema({ paymentMethodType: "card" })).toMatchObject({
      complete: true,
      fields: [],
    });
    expect(await engine.validateForm({ paymentMethodType: "card", values: {} })).toEqual({});
    engine.destroy();
  });

  it("rejects an unknown type, an unknown saved card and a malformed country", async () => {
    const { engine } = await startEngine();
    await expect(engine.formSchema({ paymentMethodType: "paypal" })).rejects.toMatchObject({
      code: "unknown_payment_method",
    });
    await expect(
      engine.formSchema({ paymentMethodType: "card", savedPaymentMethodId: "nope" }),
    ).rejects.toMatchObject({ code: "unknown_payment_method" });
    await expect(
      engine.formSchema({ paymentMethodType: "card", billingCountry: "USA" }),
    ).rejects.toMatchObject({ code: "invalid_option" });
    engine.destroy();
  });

  it("builds the schema of a saved card from its type", async () => {
    const { engine } = await startEngine({ e1: () => json(200, e1Body({}, [saved])) });
    const forSaved = await engine.formSchema({
      paymentMethodType: "card",
      savedPaymentMethodId: "token_1",
    });
    expect(forSaved.complete).toBe(true);
    expect(ids(forSaved)).toEqual(ids(await engine.formSchema({ paymentMethodType: "card" })));
    engine.destroy();
  });
});

describe("billingCountry", () => {
  const intent = { billing: { address: { country: "US" } } };

  it("builds the schema as if the country were typed", async () => {
    const { engine } = await startEngine({ e1: () => json(200, e1Body(intent)) });
    const us = await engine.formSchema({ paymentMethodType: "card" });
    const de = await engine.formSchema({ paymentMethodType: "card", billingCountry: "de" });
    expect(ids(us)).toContain("billing.address.state");
    expect(ids(de)).not.toContain("billing.address.state");
    engine.destroy();
  });

  it("is ignored, and logged, when the schema has no country field", async () => {
    const logs: { name: string; attributes: unknown }[] = [];
    const { engine } = await startEngine({ e2: json(200, e2Body("stripe")), logs });
    const plain = await engine.formSchema({ paymentMethodType: "card" });
    const forced = await engine.formSchema({ paymentMethodType: "card", billingCountry: "DE" });
    expect(forced).toEqual(plain);
    expect(logs.filter((log) => log.name === "forms.api_called").at(-1)?.attributes).toMatchObject({
      method: "schema",
      is_country_override_ignored: true,
    });
    engine.destroy();
  });

  it("neither retries nor reports the override as ignored while E2 is pending", async () => {
    const logs: { name: string; attributes: unknown }[] = [];
    const e2 = new Promise<ReturnType<typeof json>>(() => undefined);
    const instantClock = { on: false };
    const { engine } = await startEngine({ e2, logs, instantClock });
    instantClock.on = true;
    const schema = await engine.formSchema({ paymentMethodType: "card", billingCountry: "DE" });
    expect(schema.complete).toBe(false);
    expect(logs.filter((log) => log.name === "forms.api_called").at(-1)?.attributes).toMatchObject({
      is_country_override_ignored: false,
    });
    engine.destroy();
  });

  it.each(["US", "DE", "CA"])(
    "agrees with validateForm for %s: every required schema field is reported when empty",
    async (country) => {
      const { engine } = await startEngine();
      const schema = await engine.formSchema({
        paymentMethodType: "card",
        billingCountry: country,
      });
      const errors = await engine.validateForm({
        paymentMethodType: "card",
        values: { "billing.address.country": country },
      });
      const required = schema.fields
        .filter((field) => field.required && field.id !== "billing.address.country")
        .map((field) => field.id);
      expect(Object.keys(errors).sort()).toEqual(required.sort());
      engine.destroy();
    },
  );
});

describe("validateForm", () => {
  it("returns ids, codes and rule ids only", async () => {
    const { engine } = await startEngine({
      e1: () =>
        json(200, e1Body({ billing: { address: { first_name: SENTINEL, country: "US" } } })),
    });
    const errors = await engine.validateForm({
      paymentMethodType: "card",
      values: { email: "not-an-email", "unknown.id": SENTINEL },
    });
    expect(errors["email"]).toMatchObject({ code: "field_invalid" });
    expect(errors["billing.address.line1"]).toEqual({ code: "field_required", rule: "required" });
    expect(errors).not.toHaveProperty("unknown.id");
    // A prefilled name satisfies required and is not revealed.
    expect(errors).not.toHaveProperty("billing.address.first_name");
    expect(JSON.stringify(errors)).not.toContain(SENTINEL);
    engine.destroy();
  });

  it("is empty for a complete set of values", async () => {
    const { engine, logs } = await startEngine({ e2: json(200, e2Body("cybersource")) });
    const errors = await engine.validateForm({
      paymentMethodType: "card",
      values: {
        "billing.address.first_name": "Ada",
        "billing.address.last_name": "Lovelace",
        "billing.address.line1": "1 Main St",
        "billing.address.city": "San Francisco",
        "billing.address.state": "CA",
        "billing.address.zip": "94105",
        "billing.address.country": "US",
        email: "ada@example.com",
      },
    });
    expect(errors).toEqual({});
    expect(logs.at(-1)).toMatchObject({ name: "forms.api_called" });
    expect(JSON.stringify(logs)).not.toContain("Lovelace");
    engine.destroy();
  });
});

describe("formProjection of a method", () => {
  const ideal = {
    payment_method: "bank_redirect",
    payment_method_type: "ideal",
    bank_names: ["ing"],
    customer_acceptance_support: "unsupported",
  };
  const withIdeal = (): ReturnType<typeof json> => {
    const body = e1Body();
    return json(200, {
      ...body,
      payment_methods_enabled: [...body.payment_methods_enabled, ideal],
    });
  };
  const method = (type: string, category: string) => ({ mode: "method", type, category }) as const;

  it("answers a listed method with its own empty schema, complete once E2 is read", async () => {
    const { engine } = await startEngine({ e1: withIdeal });
    const { schema } = await engine.formProjection(method("ideal", "bank_redirect"));
    expect(schema).toMatchObject({
      paymentMethodType: "ideal",
      requiresCardFields: false,
      complete: true,
      fields: [],
    });
    engine.destroy();
  });

  it("answers an unlisted or mismatched pair with an empty form, and never throws for it", async () => {
    const { engine } = await startEngine({ e1: withIdeal });
    for (const [type, category] of [
      ["ideal", "wallet"],
      ["eps", "bank_redirect"],
    ] as const) {
      const { schema } = await engine.formProjection(method(type, category));
      expect(schema).toMatchObject({ paymentMethodType: type, fields: [] });
    }
    engine.destroy();
  });

  it("shows billing, shipping and other fields for the card's method form", async () => {
    const { engine } = await startEngine({ e1: withIdeal });
    const { schema } = await engine.formProjection(method("card", "card"));
    expect(ids(schema)).toEqual(ids((await engine.formProjection({ mode: "billing" })).schema));
    engine.destroy();
  });
});

describe("formProjection", () => {
  const billing = { mode: "billing" } as const;
  const intent = { billing: { address: { country: "US" } } };

  it("lists the visible fields with their layout and scope, without a new request", async () => {
    const { engine, requests, e2Requests } = await startEngine();
    const before = requests.length;
    const { schema, defaults } = await engine.formProjection(billing);
    expect(schema).toMatchObject({ complete: true, dependsOnCountry: "billing.address.country" });
    expect(ids(schema)).toEqual(ids(await engine.formSchema({ paymentMethodType: "card" })));
    expect(schema.fields.every((field) => field.scope === "billing")).toBe(true);
    expect(schema.fields.find((field) => field.id === "billing.address.city")?.layout).toEqual({
      row: "billing_city_state_row",
      weight: 1,
    });
    expect(revealSensitive(defaults)).toEqual({});
    expect(requests).toHaveLength(before);
    expect(e2Requests).toHaveLength(1);
    engine.destroy();
  });

  it("gives the defaults of shown fields only, never the hidden prefilled values", async () => {
    const logs: { name: string; attributes: unknown }[] = [];
    const { engine } = await startEngine({
      e1: () =>
        json(
          200,
          e1Body({
            email: `${SENTINEL}@example.com`,
            billing: { address: { first_name: SENTINEL, country: "US" } },
          }),
        ),
      logs,
    });
    const { schema, defaults } = await engine.formProjection(billing);
    // The first name is prefilled and its group is shown, so it is a default; the hidden email is not.
    expect(ids(schema)).toContain("billing.address.first_name");
    expect(ids(schema)).not.toContain("email");
    expect(revealSensitive(defaults)).toEqual({
      "billing.address.first_name": SENTINEL,
      "billing.address.country": "US",
    });
    expect(JSON.stringify(schema)).not.toContain(SENTINEL);
    expect(JSON.stringify(logs)).not.toContain(SENTINEL);
    expect(logs.filter((log) => log.name === "forms.api_called").at(-1)?.attributes).toEqual({
      method: "projection",
      field_count: schema.fields.length,
      error_count: 0,
      is_complete: true,
      is_country_override_ignored: false,
    });
    engine.destroy();
  });

  it("applies the country override like fetchFormSchema, and ignores it without a country field", async () => {
    const { engine } = await startEngine({ e1: () => json(200, e1Body(intent)) });
    const us = await engine.formProjection(billing);
    const de = await engine.formProjection({ ...billing, country: "de" });
    expect(ids(us.schema)).toContain("billing.address.state");
    expect(ids(de.schema)).not.toContain("billing.address.state");
    expect(ids(de.schema)).toEqual(
      ids(await engine.formSchema({ paymentMethodType: "card", billingCountry: "de" })),
    );
    // Not two letters: no override.
    expect(ids((await engine.formProjection({ ...billing, country: "USA" })).schema)).toEqual(
      ids(us.schema),
    );
    engine.destroy();

    const stripe = await startEngine({ e2: json(200, e2Body("stripe")) });
    const plain = await stripe.engine.formProjection(billing);
    expect(await stripe.engine.formProjection({ ...billing, country: "DE" })).toEqual(plain);
    stripe.engine.destroy();
  });

  it("is empty without a usable E2 and for an ended session, and throws once destroyed", async () => {
    const down = await startEngine({ e2: json(500, {}) });
    expect((await down.engine.formProjection(billing)).schema).toMatchObject({
      complete: false,
      fields: [],
    });
    down.engine.destroy();

    const { engine } = await startEngine({ e2: json(200, e2Body()) });
    await engine.confirm();
    expect(engine.snapshot.getState().state).toBe("completed");
    const ended = await engine.formProjection(billing);
    expect(ended.schema).toMatchObject({ complete: true, fields: [] });
    expect(revealSensitive(ended.defaults)).toEqual({});
    engine.destroy();
    await expect(engine.formProjection(billing)).rejects.toMatchObject({
      code: "session_destroyed",
    });
  });
});

describe("non-card methods", () => {
  type Row = RedirectRow | WalletRow;
  const rows = REDIRECT_ROWS.map((row) => [row.type, row] as const);
  const withMethods = (methodRows: readonly Row[] = REDIRECT_ROWS): ReturnType<typeof json> => {
    const body = e1Body();
    return json(200, {
      ...body,
      payment_methods_enabled: [
        ...body.payment_methods_enabled,
        ...methodRows.map((row) => ({
          payment_method: row.category,
          payment_method_type: row.type,
          customer_acceptance_support: "unsupported",
        })),
      ],
    });
  };

  // The recorded config holds card rules only: every method gets the connector `stripe` and the card's name override.
  const overrideKey = fixture.raw_configs.contexts[0]?.override_with_keys[0] ?? "";
  const e2WithMethods = (methodRows: readonly Row[] = REDIRECT_ROWS): ReturnType<typeof json> => {
    const methods = methodRows.map((row) => ({
      payment_method: row.category,
      payment_method_types: [
        {
          payment_method_type: row.type,
          criteria_rules: [{ criteria_value: "default", eligible_connectors: ["stripe"] }],
        },
      ],
    }));
    const contexts = methodRows.map((row) => ({
      id: `ctx_${row.type}`,
      condition: {
        connector: "stripe",
        payment_method: row.dimensions.paymentMethod,
        ...(row.dimensions.paymentMethodType === undefined
          ? {}
          : { payment_method_type: row.dimensions.paymentMethodType }),
      },
      override_with_keys: [overrideKey],
      priority: 1,
      weight: 1,
    }));
    return json(200, {
      ...fixture,
      payment_methods: [...fixture.payment_methods, ...methods],
      raw_configs: {
        ...fixture.raw_configs,
        contexts: [...fixture.raw_configs.contexts, ...contexts],
      },
    });
  };

  it.each(rows)(
    "%s: schema is the method form of the engine, with no values",
    async (type, row) => {
      const { engine } = await startEngine({ e1: () => withMethods(), e2: e2WithMethods() });
      const schema = await engine.formSchema({ paymentMethodType: type });
      const { schema: projected } = await engine.formProjection({
        mode: "method",
        category: row.category,
        type,
      });
      expect(schema).toMatchObject({
        paymentMethodType: type,
        requiresCardFields: false,
        complete: true,
      });
      expect(ids(schema)).toEqual(ids(projected));
      expect(ids(schema)).toEqual(["billing.address.first_name", "billing.address.last_name"]);
      expect(schema.dependsOnCountry).toBe("billing.address.country");
      expect(schema.fields[0]?.placeholder?.text).toBe("First Name");
      expect(JSON.stringify(schema)).not.toContain(SENTINEL);
      engine.destroy();
    },
  );

  it.each(rows)(
    "%s: validates required fields, answering with ids and codes only",
    async (type) => {
      const { engine } = await startEngine({ e1: () => withMethods(), e2: e2WithMethods() });
      const errors = await engine.validateForm({
        paymentMethodType: type,
        values: { "billing.address.first_name": SENTINEL, "billing.address.country": "US" },
      });
      expect(errors).toEqual({
        "billing.address.last_name": { code: "field_required", rule: "required" },
      });
      expect(JSON.stringify(errors)).not.toContain(SENTINEL);
      const schema = await engine.formSchema({ paymentMethodType: type, billingCountry: "US" });
      expect(ids(schema)).toEqual(["billing.address.first_name", "billing.address.last_name"]);
      engine.destroy();
    },
  );

  // A wallet is listed as a wallet: its form is the registry's, as for the methods of the payment frame.
  it.each(WALLET_ROWS.map((row) => [row.type, row] as const))(
    "%s: the headless schema and projection are the wallet's form, not an empty one",
    async (type, row) => {
      const { engine } = await startEngine({
        e1: () => withMethods([row]),
        e2: e2WithMethods([row]),
      });
      const schema = await engine.formSchema({ paymentMethodType: type });
      const { schema: projected } = await engine.formProjection({
        mode: "method",
        category: row.category,
        type,
      });
      expect(ids(schema)).toEqual(["billing.address.first_name", "billing.address.last_name"]);
      expect(ids(projected)).toEqual(ids(schema));
      engine.destroy();
    },
  );
});

describe("the saved card's type", () => {
  const body = e1Body({}, [saved]);
  const list = readPaymentMethodList(
    {
      ...body,
      payment_methods_enabled: [
        ...body.payment_methods_enabled,
        ...REDIRECT_ROWS.map((row) => ({
          payment_method: row.category,
          payment_method_type: row.type,
          customer_acceptance_support: "unsupported",
        })),
      ],
    },
    () => undefined,
    0,
  );
  const compiledWith = async (type: string): Promise<unknown> => {
    let seen: unknown;
    const api = createFormApi({
      forms: {
        compile: (
          ...args: readonly [unknown, { readonly cardType?: CardFunding | undefined }?]
        ) => {
          seen = args[1]?.cardType;
          return Promise.reject(new Error("stop"));
        },
      },
      slot: { state: () => ({ status: "pending" }) },
      getList: () => list,
      state: () => "ready",
      logger: { log: () => undefined, flush: () => undefined, destroy: () => undefined },
    });
    await api
      .formSchema({ paymentMethodType: type, savedPaymentMethodId: "token_1" })
      .catch(() => undefined);
    return seen;
  };

  it("narrows the connectors of the card method only", async () => {
    expect(await compiledWith("card")).toBe("credit");
    expect(await compiledWith("klarna")).toBeUndefined();
  });
});

describe("the form calls against the session's state and the compile's answer", () => {
  // A compiled form with one required field per scope.
  const scopes: readonly FieldScope[] = ["billing", "shipping", "other"];
  const scopedForm = (): CompiledForm => {
    const form = planForm({
      specs: [spec("billing.address.zip")],
      paymentMethodType: "card",
      requiresCardFields: true,
      prefill: { get: () => undefined, has: () => false },
      intentHasEmail: false,
      diagnostics: ZERO_DIAGNOSTICS,
    });
    const [field] = form.schema.fields;
    if (field === undefined) throw new Error("the fake form needs its field");
    return {
      ...form,
      schema: {
        ...form.schema,
        fields: scopes.map((scope) => ({ ...field, id: scope, scope })),
      },
    };
  };

  const card = { type: "card", category: "card", kind: "card" } as const;

  function harness(
    over: {
      state?: SessionState;
      hasList?: boolean;
      e2?: "ready" | "pending";
      kind?: "payment" | "setup";
      // Runs while the form compiles.
      during?: (session: { state: SessionState }) => void;
    } = {},
  ) {
    const session = { state: over.state ?? "ready" };
    const read = readPaymentMethodList(e1Body({}, [saved]), () => undefined, 0);
    if (read === undefined) throw new Error("the fake list must parse");
    const list = {
      ...read,
      payment: { ...read.payment, kind: over.kind ?? "payment" },
    };
    const compiled: Parameters<FormsEngine["compile"]>[] = [];
    const logs: { name: string; attributes: unknown }[] = [];
    const api = createFormApi({
      forms: {
        compile: (...args) => {
          compiled.push(args);
          over.during?.(session);
          return Promise.resolve(scopedForm());
        },
      },
      slot: {
        state: () =>
          over.e2 === "pending" ? { status: "pending" } : { status: "unavailable", reason: "test" },
      },
      getList: () => (over.hasList === false ? undefined : list),
      state: () => session.state,
      logger: {
        log: (name, attributes) => logs.push({ name, attributes }),
        flush: () => undefined,
        destroy: () => undefined,
      },
    });
    return { api, compiled, logs };
  }

  const calls: Record<string, (api: FormApi) => Promise<unknown>> = {
    fetchFormSchema: (api) => api.formSchema({ paymentMethodType: "card" }),
    validateForm: (api) => api.validateForm({ paymentMethodType: "card", values: {} }),
    formProjection: (api) => api.formProjection({ mode: "billing" }),
  };

  const emptyAnswers = async (api: FormApi): Promise<void> => {
    expect(await api.formSchema({ paymentMethodType: "card" })).toEqual({
      version: 1,
      paymentMethodType: "card",
      requiresCardFields: true,
      complete: true,
      fields: [],
    });
    expect(await api.validateForm({ paymentMethodType: "card", values: {} })).toEqual({});
    const { schema, defaults } = await api.formProjection({ mode: "billing" });
    expect(schema.fields).toEqual([]);
    expect(revealSensitive(defaults)).toEqual({});
  };

  it.each(["expired", "completed"] as const)(
    "answers empty forms and compiles nothing for a %s session",
    async (state) => {
      const { api, compiled } = harness({ state });
      await emptyAnswers(api);
      expect(compiled).toEqual([]);
    },
  );

  it("answers empty forms, and throws for nothing, without a list", async () => {
    const { api, compiled } = harness({ hasList: false });
    await emptyAnswers(api);
    expect(compiled).toEqual([]);
  });

  it.each(Object.keys(calls))("%s throws once destroyed, list or none", async (name) => {
    const { api, compiled } = harness({ state: "destroyed", hasList: false });
    await expect(calls[name]?.(api)).rejects.toThrow(`${name}(): the session was destroyed.`);
    expect(compiled).toEqual([]);
  });

  it.each(Object.keys(calls))("%s throws when destroyed while it compiles", async (name) => {
    const { api, logs } = harness({
      during: (session) => {
        session.state = "destroyed";
      },
    });
    await expect(calls[name]?.(api)).rejects.toThrow(`${name}(): the session was destroyed.`);
    expect(logs).toEqual([]);
  });

  it.each(["expired", "completed"] as const)(
    "answers empty forms when the session is %s while they compile",
    async (state) => {
      const during = (session: { state: SessionState }): void => {
        session.state = state;
      };
      const schema = await harness({ during }).api.formSchema({ paymentMethodType: "card" });
      expect(schema.fields).toEqual([]);
      const validation = harness({ during });
      expect(await validation.api.validateForm({ paymentMethodType: "card", values: {} })).toEqual(
        {},
      );
      expect(validation.logs).toEqual([]);
      const projection = await harness({ during }).api.formProjection({ mode: "billing" });
      expect(projection.schema.fields).toEqual([]);
    },
  );

  it("refuses a malformed country before it looks at the session", async () => {
    const { api } = harness({ state: "destroyed" });
    await expect(
      api.formSchema({ paymentMethodType: "card", billingCountry: "USA" }),
    ).rejects.toMatchObject({ code: "invalid_option" });
  });

  it("shows a method's shipping fields, and the address element's form none of them", async () => {
    const { api } = harness();
    const billing = await api.formProjection({ mode: "billing" });
    expect(ids(billing.schema)).toEqual(["billing", "other"]);
    const method = await api.formProjection({ mode: "method", ...card });
    expect(ids(method.schema)).toEqual(["billing", "shipping", "other"]);
  });

  it("compiles nothing for a method listed under another category", async () => {
    const { api, compiled } = harness();
    await api.formProjection({ mode: "method", type: "card", category: "wallet" });
    expect(compiled).toEqual([]);
  });

  it("leaves a country that is not two letters out of the projection's compile", async () => {
    const { api, compiled } = harness();
    await api.formProjection({ mode: "billing", country: "USA" });
    expect(compiled).toHaveLength(1);
    expect(compiled[0]?.[0].billingCountry).toBeUndefined();
  });

  it.each([
    { kind: "payment", mandateType: "non_mandate" },
    { kind: "setup", mandateType: "mandate" },
  ] as const)(
    "compiles every call for a $kind with its mandate type and card type",
    async ({ kind, mandateType }) => {
      const { api, compiled } = harness({ kind });
      await api.formSchema({ paymentMethodType: "card", savedPaymentMethodId: "token_1" });
      await api.validateForm({
        paymentMethodType: "card",
        savedPaymentMethodId: "token_1",
        values: {},
      });
      await api.formProjection({ mode: "billing" });
      expect(compiled.map(([request]) => request.mandateType)).toEqual([
        mandateType,
        mandateType,
        mandateType,
      ]);
      expect(compiled.map(([, options]) => options)).toEqual([
        { cardType: "credit", forSchema: true },
        { cardType: "credit", forSchema: true },
        { cardType: undefined, forSchema: true },
      ]);
    },
  );

  it("logs a validation with its counts, incomplete while E2 is not read", async () => {
    const { api, logs } = harness({ e2: "pending" });
    const errors = await api.validateForm({ paymentMethodType: "card", values: {} });
    expect(Object.keys(errors)).toEqual(scopes);
    expect(logs).toEqual([
      {
        name: "forms.api_called",
        attributes: {
          method: "validate",
          field_count: 3,
          error_count: 3,
          is_complete: false,
          is_country_override_ignored: false,
        },
      },
    ]);
  });
});
