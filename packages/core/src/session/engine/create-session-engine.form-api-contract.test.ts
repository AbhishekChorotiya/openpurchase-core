// Contracts of the form API over the recorded config: the id set, the IR_04 round trip and one verdict for
// `validateForm` and `confirm` (doc 24, decisions E1, E2, J6).
import { beforeAll, describe, expect, it } from "vitest";

// The recorded fixture is test data of the forms layer, not part of its public surface.
import fixture from "../../field-config/superposition/sdk-config-card.fixtures.json" with { type: "json" };
import { markSensitive } from "../../lib/brand.js";
import { confirmBodies, e2Body, json } from "../form-bridge/e1-e2-bodies.fixtures.js";
import { startEngine } from "./create-session-engine.fixtures.js";

const CONNECTORS = [
  ...new Set(
    fixture.payment_methods.flatMap((method) =>
      method.payment_method_types.flatMap((type) =>
        type.criteria_rules.flatMap((rule) => rule.eligible_connectors),
      ),
    ),
  ),
];
const COUNTRIES = fixture.raw_configs.dimensions.country.schema.enum;

// Ids and kinds are open (a new config can add some); this pin makes a rename in the planner a visible change.
async function idKinds(): Promise<Record<string, string>> {
  const { engine } = await startEngine({ e2: json(200, e2Body(...CONNECTORS)) });
  const found = new Map<string, string>();
  for (const billingCountry of COUNTRIES) {
    const schema = await engine.formSchema({ paymentMethodType: "card", billingCountry });
    for (const field of schema.fields) {
      found.set(`${field.id} (${field.group ?? "-"})`, field.kind);
    }
  }
  engine.destroy();
  return Object.fromEntries([...found].sort(([a], [b]) => a.localeCompare(b)));
}

describe("field ids of the recorded config", () => {
  let kinds: Record<string, string> = {};
  // One schema per country (252) for every connector: built once for both tests, with room for slow CI runners.
  beforeAll(async () => {
    kinds = await idKinds();
  }, 30_000);

  it("pins every id with its group and kind over all countries", () => {
    expect(kinds).toMatchSnapshot();
  });

  it("matches every id a backend IR_04 can name to an input of the schema (E2)", async () => {
    const ids = [...new Set(Object.keys(kinds).map((key) => key.split(" ")[0] ?? ""))];
    expect(ids.length).toBeGreaterThan(5);
    for (const id of ids) {
      const named =
        id === "email"
          ? ["email", "billing.email", "payment_method_data.billing.email"]
          : [id.startsWith("billing.") ? `payment_method_data.${id}` : id];
      for (const path of named) {
        const { engine } = await startEngine({
          // No connector: no required field, so the confirm reaches E4.
          e2: json(200, e2Body()),
          e4: json(400, {
            error: {
              type: "invalid_request",
              code: "IR_04",
              message: `Missing required param: ${path}`,
            },
          }),
        });
        const result = await engine.confirm();
        expect(result.error?.field, path).toBe(id);
        engine.destroy();
      }
    }
  });
});

const ADDRESS = {
  "billing.address.first_name": " Ada ",
  "billing.address.last_name": "Lovelace",
  "billing.address.line1": "1 Main St",
  "billing.address.city": "Anywhere",
  email: "ada@example.com",
};
const BY_COUNTRY: Record<string, Record<string, string>> = {
  US: { "billing.address.state": "CA", "billing.address.zip": "94105" },
  DE: { "billing.address.zip": "10115" },
  CA: { "billing.address.state": "ON", "billing.address.zip": "M5V 2T6" },
};

describe("validateForm and confirm give one verdict (J6)", () => {
  const cases = Object.entries(BY_COUNTRY).flatMap(([country, extra]) => {
    const full = { ...ADDRESS, ...extra, "billing.address.country": country };
    return [
      [country, "complete", full],
      [
        country,
        "lower-case country",
        { ...full, "billing.address.country": country.toLowerCase() },
      ],
      [country, "missing city", { ...full, "billing.address.city": "" }],
      [country, "blank zip", { ...full, "billing.address.zip": "  " }],
      [country, "bad zip", { ...full, "billing.address.zip": "!!" }],
      [country, "missing email", { ...full, email: "" }],
      [country, "bad email", { ...full, email: "not-an-email" }],
      [country, "nothing", {}],
    ] as const;
  });

  it.each(cases)("%s, %s", async (country, name, values) => {
    const { engine, requests } = await startEngine({
      e2: json(200, e2Body("cybersource")),
    });
    const errors = await engine.validateForm({ paymentMethodType: "card", values });
    const result = await engine.confirm({ forms: { values: markSensitive(values) } });
    if (Object.keys(errors).length === 0) {
      expect(result.status, `${country} ${name}`).toBe("succeeded");
      expect(confirmBodies(requests)).toHaveLength(1);
    } else {
      // Confirm reports the first error in schema order, validateForm all of them.
      expect(result.status).toBe("requires_payment_method");
      expect(result.error).toMatchObject({
        field: Object.keys(errors)[0],
        code: Object.values(errors)[0]?.code,
      });
      expect(confirmBodies(requests)).toHaveLength(0);
    }
    engine.destroy();
  });

  it("covers both verdicts in every country", async () => {
    for (const [country, extra] of Object.entries(BY_COUNTRY)) {
      const { engine } = await startEngine({ e2: json(200, e2Body("cybersource")) });
      const full = { ...ADDRESS, ...extra, "billing.address.country": country };
      await expect(
        engine.validateForm({ paymentMethodType: "card", values: full }),
      ).resolves.toEqual({});
      await expect(
        engine.validateForm({ paymentMethodType: "card", values: {} }),
      ).resolves.not.toEqual({});
      engine.destroy();
    }
  });
});
