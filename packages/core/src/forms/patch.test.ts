import { describe, expect, it } from "vitest";
import { projectDefaults, toFormWrites } from "./patch.js";
import { planForm } from "./plan.js";
import { revealSensitive } from "../lib/brand.js";
import { prefillOf, sensitiveRecord, spec, ZERO_DIAGNOSTICS } from "./forms.fixtures.js";

import type { CompiledForm, FieldSpec } from "./form-contracts.js";

function compile(specs: FieldSpec[], prefill: Record<string, string> = {}): CompiledForm {
  return planForm({
    specs,
    paymentMethodType: "card",
    requiresCardFields: true,
    prefill: prefillOf(prefill),
    intentHasEmail: Object.hasOwn(prefill, "email"),
    diagnostics: ZERO_DIAGNOSTICS,
  });
}
const flat = (c: CompiledForm, values?: Record<string, string>) => {
  const out = toFormWrites(c, values === undefined ? undefined : sensitiveRecord(values));
  // The values are as chosen: the confirm body normalises them by `kind` (form-patch.test.ts).
  return { ...out, writes: out.writes.map((w) => [w.path.join("."), w.value.reveal()]) };
};
const kinds = (c: CompiledForm, values: Record<string, string>) => {
  const { writes } = toFormWrites(c, sensitiveRecord(values));
  return writes.map((w) => [w.path.join("."), w.kind]);
};

describe("toFormWrites", () => {
  const specs = [
    spec("billing.address.line1"),
    spec("billing.address.country", { kind: "country" }),
    spec("billing.address.first_name", { kind: "name" }),
  ];

  it("writes typed values to their targets as chosen, each with its field kind", () => {
    const { writes } = flat(compile(specs), {
      "billing.address.line1": "  1 Main  ",
      "billing.address.country": " de ",
      "billing.address.first_name": "Ada",
    });
    expect(writes).toEqual([
      ["payment_method_data.billing.address.line1", "  1 Main  "],
      ["payment_method_data.billing.address.country", " de "],
      ["payment_method_data.billing.address.first_name", "Ada"],
    ]);
    expect(
      kinds(compile(specs), {
        "billing.address.line1": "x",
        "billing.address.country": "de",
        "billing.address.first_name": "Ada",
      }),
    ).toEqual([
      ["payment_method_data.billing.address.line1", "text"],
      ["payment_method_data.billing.address.country", "country"],
      ["payment_method_data.billing.address.first_name", "name"],
    ]);
  });

  it("omits blank values instead of sending empty strings", () => {
    const { writes } = flat(compile(specs), { "billing.address.line1": "   " });
    expect(writes).toEqual([]);
  });

  it("writes implicit values of hidden fields next to typed values of visible ones", () => {
    const form = compile(specs, {
      "billing.address.line1": "Implicit St",
      "billing.address.country": "us",
    });
    expect(flat(form).writes).toEqual([
      ["payment_method_data.billing.address.line1", "Implicit St"],
      ["payment_method_data.billing.address.country", "US"],
    ]);
    // line1 and country are hidden; first_name stays visible and takes the typed value.
    const mixed = flat(form, { "billing.address.first_name": "Ada" });
    expect(mixed.writes).toContainEqual(["payment_method_data.billing.address.first_name", "Ada"]);
    expect(mixed.writes).toContainEqual([
      "payment_method_data.billing.address.line1",
      "Implicit St",
    ]);
  });

  it("tags a hidden value with the planner's kind (already normalised by the planner), not one read from the id's shape", () => {
    const form = compile([spec("billing.address.state", { kind: "country" })], {
      "billing.address.state": "de",
    });
    expect(toFormWrites(form).writes.map((w) => [w.value.reveal(), w.kind])).toEqual([
      ["DE", "country"],
    ]);
  });

  it("fans an email value out to every target, root email included", () => {
    const form = compile([
      spec("billing.email", { kind: "email" }),
      spec("email", { kind: "email" }),
    ]);
    expect(flat(form, { email: " a@b.co " }).writes).toEqual([
      ["payment_method_data.billing.email", " a@b.co "],
      ["email", " a@b.co "],
    ]);
  });

  it("writes array index segments as numbers", () => {
    const form = compile([
      spec("shipping.address.line1", { target: { path: ["shipping", "address", "line1"] } }),
    ]);
    expect(
      toFormWrites(form, sensitiveRecord({ "shipping.address.line1": "x" })).writes[0]?.path,
    ).toEqual(["shipping", "address", "line1"]);
  });

  it("writes a visible default when nothing was typed, and typed wins over it", () => {
    const form = compile([spec("billing.address.line1", { shouldRenderWhenPrefilled: true })], {
      "billing.address.line1": "Default St",
    });
    expect(flat(form).writes).toEqual([
      ["payment_method_data.billing.address.line1", "Default St"],
    ]);
    expect(flat(form, { "billing.address.line1": "Typed Rd" }).writes).toEqual([
      ["payment_method_data.billing.address.line1", "Typed Rd"],
    ]);
    expect(flat(form, { "billing.address.line1": "  " }).writes).toEqual([
      ["payment_method_data.billing.address.line1", "Default St"],
    ]);
  });

  it("does not refill a visible field the customer cleared, and still fills the others", () => {
    const form = compile(
      [
        spec("billing.address.line2", {
          shouldRenderWhenPrefilled: true,
          rules: [{ rule: "max_length", value: 255 }],
        }),
        spec("billing.address.line1", { shouldRenderWhenPrefilled: true }),
      ],
      { "billing.address.line2": "Flat 4", "billing.address.line1": "Default St" },
    );
    const out = toFormWrites(form, sensitiveRecord({ "billing.address.line2": "" }), {
      cleared: new Set(["billing.address.line2"]),
    });
    expect(out.writes.map((w) => [w.path.join("."), w.value.reveal()])).toEqual([
      ["payment_method_data.billing.address.line1", "Default St"],
    ]);
    // Without the marker a blank value still falls back to the default.
    expect(flat(form, { "billing.address.line2": "" }).writes).toHaveLength(2);
  });

  it("ignores and counts typed values for hidden (implicit) fields", () => {
    const form = compile([spec("billing.address.line1")], {
      "billing.address.line1": "Implicit St",
    });
    const out = flat(form, { "billing.address.line1": "Typed Rd" });
    expect(out.ignoredFields).toBe(1);
    expect(out.writes).toEqual([["payment_method_data.billing.address.line1", "Implicit St"]]);
  });

  it("never writes a root email when the intent has one", () => {
    const form = compile([spec("email", { kind: "email" })]);
    const values = sensitiveRecord({ email: "a@b.co" });
    expect(toFormWrites(form, values).writes.map((w) => w.path.join("."))).toEqual(["email"]);
    const blocked = toFormWrites(form, values, { intentHasEmail: true });
    expect(blocked.writes).toEqual([]);
    expect(blocked.droppedTargets).toBe(1);
  });

  it("counts typed values of unknown fields and does not write them", () => {
    const out = flat(compile(specs), {
      "billing.address.line1": "x",
      nope: "y",
      __proto__: "z",
    });
    expect(out.ignoredFields).toBeGreaterThanOrEqual(1);
    expect(out.writes.map(([p]) => p)).not.toContain("nope");
  });

  it("drops and counts a target that fails the allowlist", () => {
    // The planner already drops such specs; a hand-built form checks the write-time guard on its own.
    const base = compile([spec("billing.address.line1")]);
    const bad: CompiledForm = {
      ...base,
      targets: new Map([
        ["billing.address.line1", [{ path: ["amount"] }]],
        ["billing.address.city", [{ path: ["payment_method_data", "card", "number"] }]],
      ]),
    };
    const out = toFormWrites(
      bad,
      sensitiveRecord({ "billing.address.line1": "1", "billing.address.city": "x" }),
    );
    expect(out.writes).toEqual([]);
    expect(out.droppedTargets).toBe(1);
  });

  it("keeps values sensitive and out of counts", () => {
    const out = toFormWrites(
      compile(specs),
      sensitiveRecord({ "billing.address.line1": "SENTINEL-VALUE-123" }),
    );
    expect(JSON.stringify({ i: out.ignoredFields, d: out.droppedTargets })).not.toContain(
      "SENTINEL",
    );
    expect(out.writes[0]?.value.reveal()).toBe("SENTINEL-VALUE-123");
    expect(JSON.stringify(out.writes)).not.toContain("SENTINEL");
  });
});

describe("projectDefaults", () => {
  it("gives the defaults of the listed ids only, never hidden implicit values", () => {
    const form = compile(
      [
        spec("billing.address.line1", { shouldRenderWhenPrefilled: true }),
        spec("billing.address.city", { shouldRenderWhenPrefilled: true }),
        spec("billing.phone.number"),
      ],
      {
        "billing.address.line1": "1 Main",
        "billing.address.city": "Berlin",
        "billing.phone.number": "+4915112345678",
      },
    );
    const shown = projectDefaults(form.defaults, ["billing.address.line1", "billing.phone.number"]);
    expect(revealSensitive(shown)).toEqual({ "billing.address.line1": "1 Main" });
  });
});
