// Privacy sentinel suite (doc 09, decision C25/C26): customer values put into the intent, typed into the form or echoed by
// the backend must appear in the confirm request body and nowhere else the SDK controls.
import { describe, expect, it } from "vitest";

// The recorded fixture is test data of the forms layer, not part of its public surface.
import fixture from "../../field-config/superposition/sdk-config-card.fixtures.json" with { type: "json" };
import { readSdkConfig } from "../../api/readers/sdk-config.js";
import { SensitiveIntentPrefill } from "../../api/readers/intent-prefill.js";
import { markSensitive, revealSensitive } from "../../lib/brand.js";
import { createFormsEngine } from "../form-bridge/forms-engine.js";
import { createE2FieldConfig } from "../form-bridge/field-config-source.js";
import { confirmBodies, e1Body, e2Body, json } from "../form-bridge/e1-e2-bodies.fixtures.js";
import { startEngine } from "./create-session-engine.fixtures.js";

const TYPED = "SENTINEL_TYPED_x7Qk";
const PREFILL = "SENTINEL_PREFILL_m2Zp";
const ECHO = "SENTINEL_ECHO_b9Lw";
const SENTINELS = [TYPED, PREFILL, ECHO];

const typedValues = () =>
  markSensitive({
    "billing.address.first_name": `${TYPED}_first`,
    "billing.address.last_name": `${TYPED}_last`,
    "billing.address.line1": `${TYPED}_line1`,
    "billing.address.city": `${TYPED}_city`,
    "billing.address.state": "CA",
    "billing.address.zip": "94105",
    "billing.address.country": "US",
    email: `${TYPED}@example.com`,
  });

function expectNoSentinel(label: string, value: unknown): void {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const sentinel of SENTINELS) {
    expect(text, `${label} leaks ${sentinel}`).not.toContain(sentinel);
  }
}

const intent = {
  billing: { address: { first_name: `${PREFILL}_first`, country: "US" } },
  shipping: { address: { line1: `${PREFILL}_ship` } },
  email: `${PREFILL}@example.com`,
  phone: { number: `${PREFILL}_phone` },
  name: `${PREFILL}_name`,
};

describe("privacy sentinels", () => {
  it("keeps typed values, prefill and echoed backend data out of results, snapshot and logs", async () => {
    const logs: { name: string; attributes: unknown }[] = [];
    const { engine, requests } = await startEngine({
      e1: () => json(200, e1Body(intent)),
      e2: json(200, e2Body("cybersource")),
      e4: json(200, {
        payment_id: "pay_123",
        status: "succeeded",
        amount: 1000,
        currency: "USD",
        email: `${ECHO}@example.com`,
        billing: { address: { line1: `${ECHO}_line1` }, email: `${ECHO}@example.com` },
        shipping: { address: { line1: `${ECHO}_ship` } },
        customer: { name: `${ECHO}_customer`, email: `${ECHO}@example.com` },
      }),
      logs,
    });
    expectNoSentinel("snapshot before", engine.snapshot.getState());
    expectNoSentinel("config fields", await engine.formSchema({ paymentMethodType: "card" }));

    const result = await engine.confirm({ forms: { values: typedValues() } });
    expect(result.status).toBe("succeeded");
    expectNoSentinel("result", result);
    expectNoSentinel("snapshot", engine.snapshot.getState());
    expectNoSentinel("logs", logs);

    // The typed values do reach the request: that is the point of the form.
    expect(JSON.stringify(confirmBodies(requests))).toContain(TYPED);
    engine.destroy();
  });

  it("keeps values out of an enforcement refusal and out of an IR_04 mapped error", async () => {
    const logs: { name: string; attributes: unknown }[] = [];
    const refused = await startEngine({
      e1: () => json(200, e1Body(intent)),
      e2: json(200, e2Body("cybersource")),
      logs,
    });
    const first = await refused.engine.confirm({
      forms: { values: markSensitive({ "billing.address.first_name": `${TYPED}_first` }) },
    });
    expect(first.error?.code).toBe("field_required");
    expectNoSentinel("refusal", first);
    expectNoSentinel("refusal logs", logs);
    refused.engine.destroy();

    const mapped = await startEngine({
      e1: () => json(200, e1Body(intent)),
      e2: json(200, e2Body("cybersource")),
      e4: json(400, {
        error: {
          type: "invalid_request",
          code: "IR_04",
          message: `Missing required param: payment_method_data.billing.address.city ${ECHO} ${TYPED}`,
        },
      }),
      logs,
    });
    const second = await mapped.engine.confirm({ forms: { values: typedValues() } });
    expect(second.error).toMatchObject({ code: "field_required", field: "billing.address.city" });
    expectNoSentinel("IR_04 result", second);
    expectNoSentinel("IR_04 logs", logs);
    mapped.engine.destroy();
  });

  it("keeps values out of what a thrown transport error or an integration error says", async () => {
    const logs: { name: string; attributes: unknown }[] = [];
    const { engine } = await startEngine({
      e1: () => json(200, e1Body(intent)),
      e2: json(200, e2Body("cybersource")),
      e4: json(200, {}),
      logs,
    });
    let thrown: unknown;
    try {
      await engine.confirm({
        paymentMethod: { savedPaymentMethodId: `${TYPED}_missing` },
        forms: { values: typedValues() },
      });
    } catch (error) {
      thrown = error;
    }
    if (!(thrown instanceof Error)) throw new Error("expected an Error");
    expectNoSentinel("thrown message", thrown.message);
    expectNoSentinel("thrown object", JSON.stringify(thrown, Object.getOwnPropertyNames(thrown)));
    expectNoSentinel("logs", logs);
    engine.destroy();
  });

  it("redacts the prefill holder and the compiled form's serializable parts", async () => {
    const prefill = new SensitiveIntentPrefill(
      new Map([
        ["billing.address.first_name", `${PREFILL}_first`],
        ["email", `${PREFILL}@example.com`],
      ]),
    );
    expect(JSON.stringify(prefill)).toBe('"[redacted]"');
    expect(String(prefill)).toBe("[redacted]");
    expect(JSON.stringify({ prefill })).not.toContain(PREFILL);
    expect(JSON.stringify(Object.entries(prefill))).not.toContain(PREFILL);

    const config = readSdkConfig(fixture, () => undefined);
    if (config === undefined) throw new Error("the recorded config must parse");
    expect(JSON.stringify(config)).not.toContain("merchant_fake_0001");
    expect(JSON.stringify(config)).not.toContain("pro_fakeProfile0001");

    const list = {
      payment: { id: "pay_1", status: "requires_payment_method", amount: 1, kind: "payment" },
      paymentMethods: [],
      savedPaymentMethods: [],
      savedFunding: new Map(),
      cardNetworksByType: { credit: ["Visa"], debit: ["Visa"] },
      prefill,
      hasEmail: false,
      intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
    } as const;
    expect(JSON.stringify(list)).not.toContain(PREFILL);

    const forms = createFormsEngine({
      fieldConfig: createE2FieldConfig({
        slot: { whenSettled: () => Promise.resolve({ status: "ready", config }) },
      }),
      getList: () => list,
      clock: { now: () => 0 },
      logger: { log: () => undefined, flush: () => undefined, destroy: () => undefined },
    });
    const compiled = await forms.compile({
      paymentMethod: "card",
      category: "card",
      kind: "card",
      mandateType: "non_mandate",
      values: typedValues(),
    });
    // `implicit` is the engine's own in-memory record of prefilled values and is never serialized; everything that
    // can reach a protocol message, a snapshot or a log is value-free.
    expectNoSentinel("compiled form", {
      schema: compiled.schema,
      missing: compiled.missing,
      diagnostics: compiled.diagnostics,
      targets: [...compiled.targets],
    });
    expect(JSON.stringify(compiled.schema)).not.toContain(TYPED);
  });

  it("keeps typed values out of validation errors, refusals and thrown text (B3)", async () => {
    const logs: { name: string; attributes: unknown }[] = [];
    const { engine } = await startEngine({
      e2: json(200, e2Body("cybersource")),
      logs,
    });
    const values = { ...revealSensitive(typedValues()), email: TYPED };
    const errors = await engine.validateForm({ paymentMethodType: "card", values });
    expect(errors["email"]).toMatchObject({ code: "field_invalid" });
    expectNoSentinel("errors", errors);
    const refused = await engine.confirm({ forms: { values: markSensitive(values) } });
    expect(refused.error).toMatchObject({ code: "field_invalid", field: "email" });
    expectNoSentinel("refusal", refused);
    let thrown: unknown;
    try {
      await engine.validateForm({ paymentMethodType: `${TYPED}_type`, values });
    } catch (error) {
      thrown = error;
    }
    if (!(thrown instanceof Error)) throw new Error("expected an Error");
    expectNoSentinel("thrown", thrown.message);
    expectNoSentinel("logs", logs);
    engine.destroy();
  });

  it("has no property named like a value in the schema (B6)", async () => {
    const { engine } = await startEngine({
      e1: () => json(200, e1Body(intent)),
      e2: json(200, e2Body("cybersource")),
    });
    const schema = await engine.formSchema({ paymentMethodType: "card" });
    expect(schema.fields.length).toBeGreaterThan(0);
    const forbidden = new Set([
      "default",
      "defaults",
      "defaultValue",
      "prefill",
      "implicit",
      "initial",
    ]);
    const walk = (node: unknown, path: string): void => {
      if (typeof node !== "object" || node === null) return;
      for (const [key, child] of Object.entries(node)) {
        expect(forbidden.has(key), `${path}.${key}`).toBe(false);
        // Option and rule values come from the config, never from the customer.
        if (key === "value") expect(path, `${path}.${key}`).toMatch(/\.(options|rules)\.\d+$/u);
        walk(child, `${path}.${key}`);
      }
    };
    walk(schema, "schema");
    expectNoSentinel("schema", schema);
    engine.destroy();
  });
});
