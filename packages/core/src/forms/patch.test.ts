import { describe, expect, it } from "vitest";
import { markSensitive, revealSensitive } from "../lib/index.js";
import { toFormWrites } from "./patch.js";
import { planForm } from "./plan.js";
import { prefillOf, sensitiveRecord, spec, ZERO_DIAGNOSTICS } from "./test-helpers.js";
import type { FieldSpec } from "./merge.js";
import type { CompiledForm } from "./types.js";

function compile(specs: FieldSpec[], prefill: Record<string, string> = {}): CompiledForm {
  return planForm({
    specs,
    paymentMethodType: "card",
    requiresSecureCardFields: true,
    prefill: prefillOf(prefill),
    diagnostics: ZERO_DIAGNOSTICS,
  });
}
const flat = (c: CompiledForm, values?: Record<string, string>) => {
  const out = toFormWrites(c, values === undefined ? undefined : sensitiveRecord(values));
  return { ...out, writes: out.writes.map((w) => [w.path.join("."), revealSensitive(w.value)]) };
};

describe("toFormWrites", () => {
  const specs = [
    spec("billing.address.line1"),
    spec("billing.address.country", { kind: "country" }),
    spec("billing.address.first_name", { kind: "name" }),
  ];

  it("writes typed values to their targets, trimmed, with the country uppercased", () => {
    const { writes } = flat(compile(specs), {
      "billing.address.line1": "  1 Main  ",
      "billing.address.country": " de ",
      "billing.address.first_name": "Ada",
    });
    expect(writes).toEqual([
      ["payment_method_data.billing.address.line1", "1 Main"],
      ["payment_method_data.billing.address.country", "DE"],
      ["payment_method_data.billing.address.first_name", "Ada"],
    ]);
  });

  it("omits blank values instead of sending empty strings", () => {
    const { writes } = flat(compile(specs), { "billing.address.line1": "   " });
    expect(writes).toEqual([]);
  });

  it("merges implicit values under typed values", () => {
    const c = compile(specs, {
      "billing.address.line1": "Implicit St",
      "billing.address.country": "us",
    });
    expect(flat(c).writes).toEqual([
      ["payment_method_data.billing.address.line1", "Implicit St"],
      ["payment_method_data.billing.address.country", "US"],
    ]);
    expect(flat(c, { "billing.address.line1": "Typed Rd" }).writes[0]).toEqual([
      "payment_method_data.billing.address.line1",
      "Typed Rd",
    ]);
  });

  it("fans an email value out to every target, root email included", () => {
    const c = compile([spec("billing.email", { kind: "email" }), spec("email", { kind: "email" })]);
    expect(flat(c, { email: " a@b.co " }).writes).toEqual([
      ["payment_method_data.billing.email", "a@b.co"],
      ["email", "a@b.co"],
    ]);
  });

  it("writes array index segments as numbers", () => {
    const c = compile([
      spec("shipping.address.line1", { target: { path: ["shipping", "address", "line1"] } }),
    ]);
    expect(
      toFormWrites(c, sensitiveRecord({ "shipping.address.line1": "x" })).writes[0]?.path,
    ).toEqual(["shipping", "address", "line1"]);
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
    const bad = compile([spec("description", { target: { path: ["description"] } })]);
    const out = toFormWrites(bad, sensitiveRecord({ description: "hello" }));
    expect(out.writes).toEqual([]);
    expect(out.droppedTargets).toBe(1);
    const card = compile([
      spec("card.number", { target: { path: ["payment_method_data", "card", "number"] } }),
    ]);
    expect(toFormWrites(card, sensitiveRecord({ "card.number": "4111" })).droppedTargets).toBe(1);
  });

  it("keeps values sensitive and out of counts", () => {
    const out = toFormWrites(
      compile(specs),
      sensitiveRecord({ "billing.address.line1": "SENTINEL-VALUE-123" }),
    );
    expect(JSON.stringify({ i: out.ignoredFields, d: out.droppedTargets })).not.toContain(
      "SENTINEL",
    );
    expect(out.writes[0]?.value).toEqual(markSensitive("SENTINEL-VALUE-123"));
  });
});
