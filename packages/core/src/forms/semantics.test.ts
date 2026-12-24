import { describe, expect, it } from "vitest";
import { defaultRules, groupOf, scopeOf, toInputSpecs } from "./semantics.js";
import { spec } from "./forms.fixtures.js";

// The input a lone spec of this id becomes.
const inputIdOf = (id: string) => toInputSpecs([spec(id)])[0]?.id;

describe("groupOf", () => {
  it.each([
    ["billing.address.first_name", "name"],
    ["billing.address.last_name", "name"],
    ["billing.address.line1", "address"],
    ["billing.address.country", "address"],
    ["billing.phone.number", "phone"],
    ["shipping.address.line1", "shipping_address"],
    ["shipping.phone.number", "shipping_phone"],
    // A part the backend adds stays in its block.
    ["billing.address.county", "address"],
    ["billing.phone.extension", "phone"],
    ["shipping.address.county", "shipping_address"],
    ["shipping.phone.extension", "shipping_phone"],
    ["billing.email", undefined],
    ["email", undefined],
    ["shipping.email", undefined],
  ])("%s -> %s", (id, group) => {
    expect(groupOf(id)).toBe(group);
  });
});

describe("scopeOf", () => {
  it.each([
    ["billing.address.first_name", "billing"],
    ["billing.address.line1", "billing"],
    ["billing.phone.number", "billing"],
    ["email", "billing"],
    ["shipping.address.line1", "shipping"],
    ["shipping.phone.number", "shipping"],
    ["shipping.email", "shipping"],
    ["billing.address.county", "billing"],
    ["billing.phone.extension", "billing"],
    ["shipping.address.county", "shipping"],
    ["shipping.phone.extension", "shipping"],
    ["billing.email", "other"],
    ["customer.date_of_birth", "other"],
    ["description", "other"],
  ])("%s -> %s", (id, scope) => {
    expect(scopeOf(id)).toBe(scope);
  });
});

describe("email fan-out", () => {
  it("maps billing.email to the canonical input id and leaves shipping.email alone", () => {
    expect(inputIdOf("billing.email")).toBe("email");
    expect(inputIdOf("email")).toBe("email");
    expect(inputIdOf("shipping.email")).toBe("shipping.email");
  });

  it("collapses root and billing email into one input, billing member first", () => {
    const inputs = toInputSpecs([
      spec("email", { kind: "email", order: 300 }),
      spec("billing.email", { kind: "email", order: 200, shouldRenderWhenPrefilled: true }),
      spec("shipping.email", { kind: "email" }),
    ]);
    expect(inputs.map((i) => i.id)).toEqual(["email", "shipping.email"]);
    expect(inputs[0]?.members.map((m) => m.id)).toEqual(["billing.email", "email"]);
    expect(inputs[0]).toMatchObject({ order: 200, shouldRenderWhenPrefilled: true });
  });

  it("a lone billing.email still becomes the input `email`", () => {
    const inputs = toInputSpecs([spec("billing.email", { kind: "email" })]);
    expect(inputs.map((i) => i.id)).toEqual(["email"]);
    expect(inputs[0]?.members.map((m) => m.id)).toEqual(["billing.email"]);
  });

  it("takes the layout of the first spec of a fan-out input", () => {
    const inputs = toInputSpecs([
      spec("billing.email", { layout: { row: "email_row", weight: 2 } }),
      spec("email", { layout: { row: "other_row", weight: 1 } }),
    ]);
    expect(inputs[0]?.layout).toEqual({ row: "email_row", weight: 2 });
  });

  it("does not duplicate a member listed twice", () => {
    const inputs = toInputSpecs([spec("email"), spec("email")]);
    expect(inputs[0]?.members).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("adds implicit rules per kind", () => {
    expect(defaultRules("email")).toEqual([{ rule: "email" }]);
    expect(defaultRules("phone")).toEqual([{ rule: "phone" }]);
    expect(defaultRules("name")).toEqual([{ rule: "name" }]);
    expect(defaultRules("country")).toEqual([]);
  });
});
