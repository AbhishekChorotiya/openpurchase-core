import { describe, expect, it } from "vitest";
import { revealSensitive } from "../lib/index.js";
import { planForm, type PlanInput } from "./plan.js";
import { prefillOf, sensitiveRecord, spec, ZERO_DIAGNOSTICS } from "./test-helpers.js";
import type { FieldSpec } from "./merge.js";

const SENTINEL = "SENTINEL-VALUE-123";

function plan(
  specs: FieldSpec[],
  prefill: Record<string, string> = {},
  extra: Partial<PlanInput> = {},
) {
  return planForm({
    specs,
    paymentMethodType: "card",
    requiresSecureCardFields: true,
    prefill: prefillOf(prefill),
    diagnostics: ZERO_DIAGNOSTICS,
    ...extra,
  });
}
const ids = (c: ReturnType<typeof plan>) => c.schema.fields.map((f) => f.id);
const implicit = (c: ReturnType<typeof plan>) => revealSensitive(c.implicit);

const NAME = [
  spec("billing.address.first_name", { kind: "name", order: 10 }),
  spec("billing.address.last_name", { kind: "name", order: 20 }),
];
const ADDRESS = [
  spec("billing.address.line1", { order: 30 }),
  spec("billing.address.city", { order: 40 }),
  spec("billing.address.zip", { order: 50 }),
];

describe("planForm visibility", () => {
  it("shows unprefilled required fields in order with required and max_length first", () => {
    const c = plan([...ADDRESS, ...NAME]);
    expect(ids(c)).toEqual([
      "billing.address.first_name",
      "billing.address.last_name",
      "billing.address.line1",
      "billing.address.city",
      "billing.address.zip",
    ]);
    expect(c.schema.fields[0]?.rules.map((r) => r.rule)).toEqual([
      "required",
      "max_length",
      "name",
    ]);
    expect(c.schema.fields[0]).toMatchObject({ group: "name", required: true });
    expect(c.missing).toHaveLength(5);
  });

  it("hides a prefilled valid field and keeps its value implicit, trimmed", () => {
    const c = plan(NAME, {
      "billing.address.first_name": "  Ada ",
      "billing.address.last_name": "Lovelace",
    });
    expect(ids(c)).toEqual([]);
    expect(implicit(c)).toEqual({
      "billing.address.first_name": "Ada",
      "billing.address.last_name": "Lovelace",
    });
    expect(c.missing).toEqual([]);
  });

  it("shows a prefilled field that renders when prefilled, without making it implicit", () => {
    const c = plan([spec("billing.address.line1", { renderWhenPrefilled: true })], {
      "billing.address.line1": "1 Main",
    });
    expect(ids(c)).toEqual(["billing.address.line1"]);
    expect(implicit(c)).toEqual({});
    expect(c.missing).toEqual(["billing.address.line1"]);
  });

  it("makes the whole group visible when one member is visible (prefilled members are defaults)", () => {
    const c = plan(ADDRESS, {
      "billing.address.line1": "1 Main",
      "billing.address.city": "Berlin",
    });
    expect(ids(c)).toEqual([
      "billing.address.line1",
      "billing.address.city",
      "billing.address.zip",
    ]);
    expect(implicit(c)).toEqual({});
  });

  it("hides a fully prefilled group", () => {
    const c = plan(ADDRESS, {
      "billing.address.line1": "1 Main",
      "billing.address.city": "Berlin",
      "billing.address.zip": "10115",
    });
    expect(ids(c)).toEqual([]);
    expect(Object.keys(implicit(c))).toHaveLength(3);
  });

  it("keeps shipping groups atomic and separate from billing", () => {
    const c = plan(
      [
        spec("shipping.address.line1", { order: 1 }),
        spec("shipping.address.city", { order: 2 }),
        spec("billing.address.line1", { order: 3 }),
      ],
      { "shipping.address.line1": "9 Ship", "billing.address.line1": "1 Main" },
    );
    expect(ids(c)).toEqual(["shipping.address.line1", "shipping.address.city"]);
    expect(implicit(c)).toEqual({ "billing.address.line1": "1 Main" });
  });

  it("does not make a group atomic across name and address", () => {
    const c = plan([...NAME, ...ADDRESS], {
      "billing.address.first_name": "Ada",
      "billing.address.last_name": "L",
    });
    expect(Object.keys(implicit(c))).toEqual([
      "billing.address.first_name",
      "billing.address.last_name",
    ]);
    expect(ids(c)).toEqual(ADDRESS.map((s) => s.id));
  });
});

describe("implicit validation (C12)", () => {
  it("treats an invalid prefilled value as missing and shows its group with no implicit value", () => {
    const c = plan(
      [
        spec("billing.address.country", { kind: "country", options: ["DE", "US"], order: 1 }),
        spec("billing.address.city", { order: 2 }),
      ],
      { "billing.address.country": "UK", "billing.address.city": "Berlin" },
    );
    expect(ids(c)).toEqual(["billing.address.country", "billing.address.city"]);
    expect(implicit(c)).toEqual({});
    expect(c.missing).toContain("billing.address.country");
  });

  it("normalises a prefilled country before checking it against the options", () => {
    const c = plan([spec("billing.address.country", { kind: "country", options: ["DE"] })], {
      "billing.address.country": " de ",
    });
    expect(implicit(c)).toEqual({ "billing.address.country": "DE" });
  });

  it("rejects a prefilled value over max length or failing the regex", () => {
    const c = plan([spec("billing.address.zip", { maxLength: 3, rules: [{ rule: "required" }] })], {
      "billing.address.zip": "12345",
    });
    expect(ids(c)).toEqual(["billing.address.zip"]);
  });

  it("ignores blank prefill", () => {
    const c = plan([spec("billing.address.city")], { "billing.address.city": "   " });
    expect(ids(c)).toEqual(["billing.address.city"]);
  });
});

describe("email fan-out prefill matrix (C13)", () => {
  const billingEmail = spec("billing.email", { kind: "email", order: 100 });
  const rootEmail = spec("email", { kind: "email", order: 100 });
  const members = [billingEmail, rootEmail];
  const targetsOf = (c: ReturnType<typeof plan>) =>
    (c.targets.get("email") ?? []).map((t) => t.path.join("."));

  it("neither prefilled: one visible input `email` composing billing.email, both targets", () => {
    const c = plan(members);
    expect(ids(c)).toEqual(["email"]);
    expect(c.schema.fields[0]?.composes).toEqual(["billing.email"]);
    expect(targetsOf(c)).toEqual(["payment_method_data.billing.email", "email"]);
  });

  it("only billing.email prefilled: hidden, value reaches both targets", () => {
    const c = plan(members, { "billing.email": "a@b.co" });
    expect(ids(c)).toEqual([]);
    expect(implicit(c)).toEqual({ email: "a@b.co" });
    expect(targetsOf(c)).toEqual(["payment_method_data.billing.email", "email"]);
  });

  it("only root email prefilled: hidden, value reaches billing.email, root is never written", () => {
    const c = plan(members, { email: "a@b.co" });
    expect(ids(c)).toEqual([]);
    expect(implicit(c)).toEqual({ email: "a@b.co" });
    expect(targetsOf(c)).toEqual(["payment_method_data.billing.email"]);
  });

  it("both prefilled: billing.email wins, root not written", () => {
    const c = plan(members, { "billing.email": "b@b.co", email: "r@b.co" });
    expect(implicit(c)).toEqual({ email: "b@b.co" });
    expect(targetsOf(c)).toEqual(["payment_method_data.billing.email"]);
  });

  it("billing.email decoded alone still sees a prefilled root email", () => {
    const c = plan([billingEmail], { email: "r@b.co" });
    expect(ids(c)).toEqual([]);
    expect(implicit(c)).toEqual({ email: "r@b.co" });
  });

  it("root email only and the intent has one: the field is dropped, nothing is overwritten", () => {
    const c = plan([rootEmail], { email: "r@b.co" });
    expect(ids(c)).toEqual([]);
    expect(c.targets.size).toBe(0);
  });

  it("keeps shipping.email a separate input", () => {
    const c = plan([...members, spec("shipping.email", { kind: "email" })]);
    expect(ids(c)).toEqual(["email", "shipping.email"]);
  });
});

describe("missing, schema and diagnostics", () => {
  it("excludes fields with a typed value", () => {
    const c = plan(
      ADDRESS,
      {},
      { values: sensitiveRecord({ "billing.address.city": "Berlin", "billing.address.zip": " " }) },
    );
    expect(c.missing).toEqual(["billing.address.line1", "billing.address.zip"]);
  });

  it("sets dependsOnCountry only when a state field is visible", () => {
    const withState = plan(
      [spec("billing.address.state", { kind: "state" })],
      {},
      { dependsOnCountry: "billing.address.country" },
    );
    expect(withState.schema.dependsOnCountry).toBe("billing.address.country");
    const without = plan(ADDRESS, {}, { dependsOnCountry: "billing.address.country" });
    expect(without.schema.dependsOnCountry).toBeUndefined();
  });

  it("adds options conflicts to the diagnostics and turns options into FieldOptions", () => {
    const c = plan(
      [spec("billing.address.country", { kind: "country", options: ["DE", "US"] })],
      {},
      { optionsConflicts: 2 },
    );
    expect(c.diagnostics.optionsConflicts).toBe(2);
    expect(c.schema.fields[0]?.options).toEqual([{ value: "DE" }, { value: "US" }]);
  });

  it("never puts a prefilled value in the schema or diagnostics", () => {
    const c = plan([...NAME, spec("billing.address.line1", { renderWhenPrefilled: true })], {
      "billing.address.first_name": SENTINEL,
      "billing.address.last_name": SENTINEL,
      "billing.address.line1": SENTINEL,
    });
    expect(
      JSON.stringify({ schema: c.schema, missing: c.missing, diagnostics: c.diagnostics }),
    ).not.toContain(SENTINEL);
  });
});
