import { describe, expect, it } from "vitest";

import { type EligibilityEntry, selectCardPairs } from "./connectors.js";

const card = (types: EligibilityEntry["payment_method_types"]): EligibilityEntry[] => [
  { payment_method: "card", payment_method_types: types },
];
const rule = (value: string, ...connectors: string[]) => ({
  criteria_value: value,
  eligible_connectors: connectors,
});

describe("selectCardPairs", () => {
  const eligibility = card([
    {
      payment_method_type: "credit",
      payment_method_criteria: "card_network",
      criteria_rules: [rule("Visa", "stripe", "adyen", "adyen"), rule("Amex", "onlycredit")],
    },
    {
      payment_method_type: "debit",
      payment_method_criteria: "card_network",
      criteria_rules: [rule("Visa", "Stripe", " bambora "), rule("Star", "starconn")],
    },
  ]);

  it("builds per-type pairs, filtered by that type's networks, deduped and sorted", () => {
    expect(selectCardPairs(eligibility, { credit: ["Visa"], debit: ["Visa"] })).toEqual([
      { paymentMethodType: "Credit", connector: "adyen" },
      { paymentMethodType: "Credit", connector: "stripe" },
      { paymentMethodType: "Debit", connector: "bambora" },
      { paymentMethodType: "Debit", connector: "stripe" },
    ]);
  });

  it("uses the networks of the same wire type: a credit-only network never adds a debit pair", () => {
    const pairs = selectCardPairs(eligibility, { credit: ["Visa", "Amex"], debit: ["Visa"] });
    expect(pairs).toContainEqual({ paymentMethodType: "Credit", connector: "onlycredit" });
    expect(
      pairs.some((pair) => pair.connector === "onlycredit" && pair.paymentMethodType === "Debit"),
    ).toBe(false);
    const debitOnly = selectCardPairs(eligibility, { credit: ["Visa"], debit: ["Star"] });
    expect(debitOnly).toContainEqual({ paymentMethodType: "Debit", connector: "starconn" });
    expect(
      debitOnly.some(
        (pair) => pair.connector === "starconn" && pair.paymentMethodType === "Credit",
      ),
    ).toBe(false);
  });

  it("skips a type E1 does not offer and matches networks case-insensitively", () => {
    expect(selectCardPairs(eligibility, { credit: ["visa"] })).toEqual([
      { paymentMethodType: "Credit", connector: "adyen" },
      { paymentMethodType: "Credit", connector: "stripe" },
    ]);
    expect(selectCardPairs(eligibility, {})).toEqual([]);
    expect(selectCardPairs(eligibility, { credit: [], debit: [] })).toEqual([]);
  });

  it("unions every rule for a non-network criteria and ignores other methods and types", () => {
    const entries: EligibilityEntry[] = [
      ...card([
        {
          payment_method_type: "credit",
          payment_method_criteria: null,
          criteria_rules: [rule("x", "a"), rule("y", "b")],
        },
        {
          payment_method_type: "weird",
          payment_method_criteria: null,
          criteria_rules: [rule("x", "c")],
        },
      ]),
      {
        payment_method: "wallet",
        payment_method_types: [{ payment_method_type: "credit", criteria_rules: [rule("x", "d")] }],
      },
    ];
    expect(selectCardPairs(entries, { credit: [] })).toEqual([
      { paymentMethodType: "Credit", connector: "a" },
      { paymentMethodType: "Credit", connector: "b" },
    ]);
  });

  it("sorts connectors by code unit, not by locale", () => {
    const entries = card([
      {
        payment_method_type: "credit",
        payment_method_criteria: null,
        criteria_rules: [rule("x", "\u00e9a", "f", "z")],
      },
    ]);
    expect(selectCardPairs(entries, { credit: [] }).map((pair) => pair.connector)).toEqual([
      "f",
      "z",
      "\u00e9a",
    ]);
  });
});
