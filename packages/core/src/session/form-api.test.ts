// The headless form calls inside a real session engine over a fake HttpPort: schema, validation, state checks.
import { describe, expect, it } from "vitest";

import { e1Body, e2Body, json, startEngine } from "./forms-harness.js";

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
      requiresSecureCardFields: true,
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
