import { describe, expect, it } from "vitest";

import { isAllowedWritePath } from "../../forms/write-path.js";
import type { FieldConfigRequest } from "../../forms/types.js";
import { createV2FieldConfig, V2_ROWS_DROPPED, type V2FormEntry } from "./provider.js";
import {
  ACI_CREDIT,
  ACI_DEBIT,
  AUTHORIZEDOTNET_DEBIT,
  BANKOFAMERICA_DEBIT,
  ODD_ROWS,
  STRIPE_CREDIT,
} from "./required-fields.fixtures.js";
import { KEPT_ROWS } from "./rows.js";

const request: FieldConfigRequest = {
  paymentMethod: "card",
  category: "card",
  kind: "card",
  experience: undefined,
  banks: [],
  dimensions: undefined,
  cardNetworks: {},
  mandateType: "mandate",
  intentHasEmail: false,
};

const run = (entries: readonly V2FormEntry[], over: Partial<FieldConfigRequest> = {}) =>
  createV2FieldConfig(entries).fieldsFor({ ...request, ...over });
const idsOf = (entries: readonly V2FormEntry[], over: Partial<FieldConfigRequest> = {}) =>
  run(entries, over).specs.map((spec) => spec.id);
const droppedOf = (entries: readonly V2FormEntry[]) =>
  run(entries).diagnostics.providerCounts[V2_ROWS_DROPPED];

describe("createV2FieldConfig", () => {
  it("shows what one entry requires, in the v1 order, with bare email as billing.email", () => {
    const { specs } = run([BANKOFAMERICA_DEBIT]);
    expect(specs.map((spec) => spec.id)).toEqual([
      "billing.address.first_name",
      "billing.address.last_name",
      "billing.email",
      "billing.address.line1",
      "billing.address.city",
      "billing.address.state",
      "billing.address.country",
      "billing.address.zip",
    ]);
    const email = specs.find((spec) => spec.id === "billing.email");
    expect(email).toMatchObject({
      kind: "email",
      target: { path: ["payment_method_data", "billing", "email"] },
      maxLength: 254,
    });
    expect(specs.find((spec) => spec.id === "billing.address.country")?.kind).toBe("country");
    expect(specs.find((spec) => spec.id === "billing.address.state")?.kind).toBe("state");
  });

  it("keeps only the paths every connector entry requires (the intersection)", () => {
    expect(idsOf([BANKOFAMERICA_DEBIT, AUTHORIZEDOTNET_DEBIT])).toEqual([
      "billing.address.first_name",
      "billing.address.last_name",
      "billing.email",
    ]);
    expect(idsOf([BANKOFAMERICA_DEBIT, AUTHORIZEDOTNET_DEBIT, ACI_DEBIT])).toEqual([
      "billing.address.first_name",
      "billing.address.last_name",
    ]);
  });

  it("shows nothing when one entry requires nothing beyond the card, or when there is no entry", () => {
    expect(idsOf([BANKOFAMERICA_DEBIT, STRIPE_CREDIT])).toEqual([]);
    expect(idsOf([STRIPE_CREDIT])).toEqual([]);
    expect(idsOf([])).toEqual([]);
    expect(droppedOf([])).toBe(0);
  });

  it("asks only the entries of a saved card's funding", () => {
    const entries = [ACI_DEBIT, STRIPE_CREDIT, ACI_CREDIT];
    expect(idsOf(entries, { cardType: "debit" })).toEqual([
      "billing.address.first_name",
      "billing.address.last_name",
    ]);
    expect(idsOf(entries, { cardType: "credit" })).toEqual([]);
    expect(idsOf(entries)).toEqual([]);
  });

  it("asks nothing of another method or category", () => {
    expect(idsOf([BANKOFAMERICA_DEBIT], { kind: "redirect" })).toEqual([]);
    expect(idsOf([BANKOFAMERICA_DEBIT], { category: "wallet" })).toEqual([]);
  });

  it("drops and counts rows the form cannot carry; the card's own rows and intersected-out paths are not counted", () => {
    expect(droppedOf([BANKOFAMERICA_DEBIT, STRIPE_CREDIT])).toBe(0);
    const odd: V2FormEntry = {
      ...BANKOFAMERICA_DEBIT,
      paths: [...BANKOFAMERICA_DEBIT.paths, ...ODD_ROWS],
    };
    // The same odd rows on a second entry count once: the count is of distinct rows, not of connectors.
    expect(droppedOf([odd, odd])).toBe(ODD_ROWS.length);
    expect(idsOf([odd])).toEqual(idsOf([BANKOFAMERICA_DEBIT]));
  });

  it("drops a hostile path instead of writing it", () => {
    const hostile: V2FormEntry = {
      paymentMethod: "card",
      subtype: "credit",
      paths: [
        "__proto__",
        "constructor",
        "payment_method_data.billing.address.line1.__proto__",
        "",
      ],
    };
    expect(idsOf([hostile])).toEqual([]);
    expect(droppedOf([hostile])).toBe(4);
  });

  it("writes only to paths the builder's write policy allows, and never reads a value", () => {
    for (const [path] of KEPT_ROWS) {
      expect(isAllowedWritePath(path.split("."), { intentHasEmail: false })).toBe(true);
    }
    const specs = run([BANKOFAMERICA_DEBIT]).specs;
    for (const spec of specs) {
      expect(spec).not.toHaveProperty("prefillFrom");
      expect(spec.shouldRenderWhenPrefilled).toBe(false);
      expect(spec.rules[0]).toEqual({ rule: "required" });
    }
  });

  it("is not country sensitive and reports no events", () => {
    expect(run([BANKOFAMERICA_DEBIT])).toMatchObject({ isCountrySensitive: false, events: [] });
  });
});
