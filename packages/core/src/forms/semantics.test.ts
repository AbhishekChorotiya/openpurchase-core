import { describe, expect, it } from "vitest";
import { defaultRules, groupOf, inputIdOf, isRootEmailTarget, toInputSpecs } from "./semantics.js";
import { spec } from "./test-helpers.js";

describe("groupOf", () => {
  it.each([
    ["billing.address.first_name", "name"],
    ["billing.address.last_name", "name"],
    ["billing.address.line1", "address"],
    ["billing.address.country", "address"],
    ["billing.phone.number", "phone"],
    ["shipping.address.line1", "shipping_address"],
    ["shipping.phone.number", "shipping_phone"],
    ["billing.email", undefined],
    ["email", undefined],
    ["shipping.email", undefined],
  ])("%s -> %s", (id, group) => {
    expect(groupOf(id)).toBe(group);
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
      spec("billing.email", { kind: "email", order: 200, renderWhenPrefilled: true }),
      spec("shipping.email", { kind: "email" }),
    ]);
    expect(inputs.map((i) => i.id)).toEqual(["email", "shipping.email"]);
    expect(inputs[0]?.members.map((m) => m.id)).toEqual(["billing.email", "email"]);
    expect(inputs[0]).toMatchObject({ order: 200, renderWhenPrefilled: true });
  });

  it("a lone billing.email still becomes the input `email`", () => {
    const inputs = toInputSpecs([spec("billing.email", { kind: "email" })]);
    expect(inputs.map((i) => i.id)).toEqual(["email"]);
    expect(inputs[0]?.members.map((m) => m.id)).toEqual(["billing.email"]);
  });

  it("does not duplicate a member listed twice", () => {
    const inputs = toInputSpecs([spec("email"), spec("email")]);
    expect(inputs[0]?.members).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("recognises the root email target only", () => {
    expect(isRootEmailTarget({ path: ["email"] })).toBe(true);
    expect(isRootEmailTarget({ path: ["shipping", "email"] })).toBe(false);
    expect(isRootEmailTarget({ path: ["payment_method_data", "billing", "email"] })).toBe(false);
  });

  it("adds implicit rules per kind", () => {
    expect(defaultRules("email")).toEqual([{ rule: "email" }]);
    expect(defaultRules("phone")).toEqual([{ rule: "phone" }]);
    expect(defaultRules("name")).toEqual([{ rule: "name" }]);
    expect(defaultRules("country")).toEqual([]);
  });
});
