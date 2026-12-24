import { describe, expect, it } from "vitest";
import { planForm, type PlanInput } from "./plan.js";
import { prefillOf, revealAll, sensitiveRecord, spec, ZERO_DIAGNOSTICS } from "./forms.fixtures.js";
import type { FieldSpec } from "./form-contracts.js";

const SENTINEL = "SENTINEL-VALUE-123";

function plan(
  specs: FieldSpec[],
  prefill: Record<string, string> = {},
  extra: Partial<PlanInput> = {},
) {
  return planForm({
    specs,
    paymentMethodType: "card",
    requiresCardFields: true,
    prefill: prefillOf(prefill),
    intentHasEmail: Object.hasOwn(prefill, "email"),
    diagnostics: ZERO_DIAGNOSTICS,
    ...extra,
  });
}
const ids = (c: ReturnType<typeof plan>) => c.schema.fields.map((f) => f.id);
const implicit = (c: ReturnType<typeof plan>) => revealAll(c.implicit);
const defaults = (c: ReturnType<typeof plan>) => revealAll(c.defaults);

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
    const form = plan([...ADDRESS, ...NAME]);
    expect(ids(form)).toEqual([
      "billing.address.first_name",
      "billing.address.last_name",
      "billing.address.line1",
      "billing.address.city",
      "billing.address.zip",
    ]);
    expect(form.schema.fields[0]?.rules.map((r) => r.rule)).toEqual([
      "required",
      "max_length",
      "name",
    ]);
    expect(form.schema.fields[0]).toMatchObject({ group: "name", required: true });
    expect(form.missing).toHaveLength(5);
  });

  it("hides a prefilled valid field and keeps its value implicit, trimmed", () => {
    const form = plan(NAME, {
      "billing.address.first_name": "  Ada ",
      "billing.address.last_name": "Lovelace",
    });
    expect(ids(form)).toEqual([]);
    expect(implicit(form)).toEqual({
      "billing.address.first_name": "Ada",
      "billing.address.last_name": "Lovelace",
    });
    expect(form.missing).toEqual([]);
  });

  it("shows a prefilled field that renders when prefilled, without making it implicit", () => {
    const form = plan([spec("billing.address.line1", { shouldRenderWhenPrefilled: true })], {
      "billing.address.line1": "1 Main",
    });
    expect(ids(form)).toEqual(["billing.address.line1"]);
    expect(implicit(form)).toEqual({});
    expect(defaults(form)).toEqual({ "billing.address.line1": "1 Main" });
    expect(form.missing).toEqual([]);
  });

  it("makes the whole group visible when one member is visible (prefilled members are defaults)", () => {
    const form = plan(ADDRESS, {
      "billing.address.line1": "1 Main",
      "billing.address.city": "Berlin",
    });
    expect(ids(form)).toEqual([
      "billing.address.line1",
      "billing.address.city",
      "billing.address.zip",
    ]);
    expect(implicit(form)).toEqual({});
    expect(defaults(form)).toEqual({
      "billing.address.line1": "1 Main",
      "billing.address.city": "Berlin",
    });
    expect(form.missing).toEqual(["billing.address.zip"]);
  });

  it("hides a fully prefilled group", () => {
    const form = plan(ADDRESS, {
      "billing.address.line1": "1 Main",
      "billing.address.city": "Berlin",
      "billing.address.zip": "10115",
    });
    expect(ids(form)).toEqual([]);
    expect(Object.keys(implicit(form))).toHaveLength(3);
  });

  it("keeps shipping groups atomic and separate from billing", () => {
    const form = plan(
      [
        spec("shipping.address.line1", { order: 1 }),
        spec("shipping.address.city", { order: 2 }),
        spec("billing.address.line1", { order: 3 }),
      ],
      { "shipping.address.line1": "9 Ship", "billing.address.line1": "1 Main" },
    );
    expect(ids(form)).toEqual(["shipping.address.line1", "shipping.address.city"]);
    expect(implicit(form)).toEqual({ "billing.address.line1": "1 Main" });
  });

  it("does not make a group atomic across name and address", () => {
    const form = plan([...NAME, ...ADDRESS], {
      "billing.address.first_name": "Ada",
      "billing.address.last_name": "L",
    });
    expect(Object.keys(implicit(form))).toEqual([
      "billing.address.first_name",
      "billing.address.last_name",
    ]);
    expect(ids(form)).toEqual(ADDRESS.map((s) => s.id));
  });
});

describe("implicit validation (C12)", () => {
  it("treats an invalid prefilled value as missing and shows its group with no implicit value", () => {
    const form = plan(
      [
        spec("billing.address.country", { kind: "country", options: ["DE", "US"], order: 1 }),
        spec("billing.address.city", { order: 2 }),
      ],
      { "billing.address.country": "UK", "billing.address.city": "Berlin" },
    );
    expect(ids(form)).toEqual(["billing.address.country", "billing.address.city"]);
    expect(implicit(form)).toEqual({});
    expect(form.missing).toContain("billing.address.country");
  });

  it("normalises a prefilled country before checking it against the options", () => {
    const form = plan([spec("billing.address.country", { kind: "country", options: ["DE"] })], {
      "billing.address.country": " de ",
    });
    expect(implicit(form)).toEqual({ "billing.address.country": "DE" });
  });

  it("rejects a prefilled value over max length or failing the regex", () => {
    const form = plan(
      [spec("billing.address.zip", { maxLength: 3, rules: [{ rule: "required" }] })],
      {
        "billing.address.zip": "12345",
      },
    );
    expect(ids(form)).toEqual(["billing.address.zip"]);
  });

  it("ignores blank prefill", () => {
    const form = plan([spec("billing.address.city")], { "billing.address.city": "   " });
    expect(ids(form)).toEqual(["billing.address.city"]);
  });
});

describe("email fan-out prefill matrix (C13)", () => {
  const billingEmail = spec("billing.email", { kind: "email", order: 100 });
  const rootEmail = spec("email", { kind: "email", order: 100 });
  const members = [billingEmail, rootEmail];
  const targetsOf = (c: ReturnType<typeof plan>) =>
    (c.targets.get("email") ?? []).map((t) => t.path.join("."));

  it("neither prefilled: one visible input `email` composing billing.email, both targets", () => {
    const form = plan(members);
    expect(ids(form)).toEqual(["email"]);
    expect(form.schema.fields[0]?.composes).toEqual(["billing.email"]);
    expect(targetsOf(form)).toEqual(["payment_method_data.billing.email", "email"]);
  });

  it("only billing.email prefilled: hidden, value reaches both targets", () => {
    const form = plan(members, { "billing.email": "a@b.co" });
    expect(ids(form)).toEqual([]);
    expect(implicit(form)).toEqual({ email: "a@b.co" });
    expect(targetsOf(form)).toEqual(["payment_method_data.billing.email", "email"]);
  });

  it("only root email prefilled: hidden, value reaches billing.email, root is never written", () => {
    const form = plan(members, { email: "a@b.co" });
    expect(ids(form)).toEqual([]);
    expect(implicit(form)).toEqual({ email: "a@b.co" });
    expect(targetsOf(form)).toEqual(["payment_method_data.billing.email"]);
  });

  it("both prefilled: billing.email wins, root not written", () => {
    const form = plan(members, { "billing.email": "b@b.co", email: "r@b.co" });
    expect(implicit(form)).toEqual({ email: "b@b.co" });
    expect(targetsOf(form)).toEqual(["payment_method_data.billing.email"]);
  });

  it("billing.email decoded alone still sees a prefilled root email", () => {
    const form = plan([billingEmail], { email: "r@b.co" });
    expect(ids(form)).toEqual([]);
    expect(implicit(form)).toEqual({ email: "r@b.co" });
  });

  it("root email only and the intent has one: the field is dropped, nothing is overwritten", () => {
    const form = plan([rootEmail], { email: "r@b.co" });
    expect(ids(form)).toEqual([]);
    expect(form.targets.size).toBe(0);
  });

  it("keeps shipping.email a separate input", () => {
    const form = plan([...members, spec("shipping.email", { kind: "email" })]);
    expect(ids(form)).toEqual(["email", "shipping.email"]);
  });
});

describe("write-path policy in the planner", () => {
  it("drops a spec whose every target is denied, counts it and reports its id", () => {
    const form = plan([
      spec("amount", { target: { path: ["amount"] } }),
      spec("card.number", { target: { path: ["payment_method_data", "card", "number"] } }),
      spec("billing.address.line1"),
    ]);
    expect(ids(form)).toEqual(["billing.address.line1"]);
    expect(form.diagnostics.rejectedTargets).toBe(2);
    expect(form.rejectedIds).toEqual(["amount", "card.number"]);
    expect(form.targets.has("amount")).toBe(false);
  });

  it("does not count a root email dropped only because the intent has one", () => {
    const form = plan([spec("email", { kind: "email" })], {}, { intentHasEmail: true });
    expect(ids(form)).toEqual([]);
    expect(form.diagnostics.rejectedTargets).toBe(0);
    expect(form.rejectedIds).toEqual([]);
  });

  it("takes intentHasEmail from the input, not from the prefill", () => {
    const form = plan(
      [spec("email", { kind: "email" })],
      { email: "r@b.co" },
      { intentHasEmail: false },
    );
    expect(ids(form)).toEqual([]);
    expect(form.targets.get("email")?.map((t) => t.path.join("."))).toEqual(["email"]);
  });
});

describe("missing, schema and diagnostics", () => {
  it("excludes fields with a typed value", () => {
    const form = plan(
      ADDRESS,
      {},
      { values: sensitiveRecord({ "billing.address.city": "Berlin", "billing.address.zip": " " }) },
    );
    expect(form.missing).toEqual(["billing.address.line1", "billing.address.zip"]);
  });

  it("sets dependsOnCountry when a country field is visible", () => {
    const form = plan(
      [spec("billing.address.country", { kind: "country" })],
      {},
      { dependsOnCountry: "billing.address.country" },
    );
    expect(form.schema.dependsOnCountry).toBe("billing.address.country");
  });

  it("falls back to the visible country field id", () => {
    const form = plan([spec("billing.address.country", { kind: "country" })]);
    expect(form.schema.dependsOnCountry).toBe("billing.address.country");
  });

  it("sets dependsOnCountry when the provider reports that country changes its result", () => {
    const form = plan(
      ADDRESS,
      {},
      { dependsOnCountry: "billing.address.country", countryChangesResult: true },
    );
    expect(form.schema.dependsOnCountry).toBe("billing.address.country");
  });

  it("leaves dependsOnCountry unset without a visible country field or a provider report", () => {
    const withState = plan(
      [spec("billing.address.state", { kind: "state" })],
      {},
      { dependsOnCountry: "billing.address.country" },
    );
    expect(withState.schema.dependsOnCountry).toBeUndefined();
    const hiddenCountry = plan(
      [spec("billing.address.country", { kind: "country" })],
      { "billing.address.country": "DE" },
      { dependsOnCountry: "billing.address.country" },
    );
    expect(hiddenCountry.schema.dependsOnCountry).toBeUndefined();
  });

  it("counts an unsafe provider regex as dropped and removes the rule", () => {
    const form = plan([
      spec("billing.address.zip", {
        rules: [
          { rule: "required" },
          { rule: "regex", pattern: "^(a|b)+$" },
          { rule: "regex", pattern: "^\\d+$" },
        ],
      }),
    ]);
    expect(form.diagnostics.droppedRegexes).toBe(1);
    expect(form.schema.fields[0]?.rules.filter((r) => r.rule === "regex")).toHaveLength(1);
  });

  it("holds visible prefilled values as redacting defaults", () => {
    const form = plan([spec("billing.address.line1", { shouldRenderWhenPrefilled: true })], {
      "billing.address.line1": SENTINEL,
    });
    expect(JSON.stringify(form.defaults)).not.toContain(SENTINEL);
    expect(JSON.stringify(form.implicit)).not.toContain(SENTINEL);
    expect(String(form.defaults)).toBe("[redacted]");
  });

  it("adds options conflicts to the diagnostics and turns options into FieldOptions", () => {
    const form = plan(
      [spec("billing.address.country", { kind: "country", options: ["DE", "US"] })],
      {},
      { optionsConflicts: 2 },
    );
    expect(form.diagnostics.optionsConflicts).toBe(2);
    expect(form.schema.fields[0]?.options).toEqual([{ value: "DE" }, { value: "US" }]);
  });

  it("sets a typed scope on every field and carries the config layout", () => {
    const form = plan([
      spec("billing.address.line1", { order: 1, layout: { row: "r1", weight: 2 } }),
      spec("shipping.email", { order: 2 }),
      spec("customer.date_of_birth", { order: 3 }),
      spec("billing.email", { order: 4, kind: "email" }),
    ]);
    expect(form.schema.fields.map((f) => [f.id, f.scope])).toEqual([
      ["billing.address.line1", "billing"],
      ["shipping.email", "shipping"],
      ["customer.date_of_birth", "other"],
      ["email", "billing"],
    ]);
    expect(form.schema.fields[0]?.layout).toEqual({ row: "r1", weight: 2 });
    expect(form.schema.fields[1]).not.toHaveProperty("layout");
  });

  it("never puts a prefilled value in the schema or diagnostics", () => {
    const form = plan(
      [...NAME, spec("billing.address.line1", { shouldRenderWhenPrefilled: true })],
      {
        "billing.address.first_name": SENTINEL,
        "billing.address.last_name": SENTINEL,
        "billing.address.line1": SENTINEL,
      },
    );
    expect(
      JSON.stringify({ schema: form.schema, missing: form.missing, diagnostics: form.diagnostics }),
    ).not.toContain(SENTINEL);
  });
});
