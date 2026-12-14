import { describe, expect, it } from "vitest";

import { type EligibilityEntry, selectCardPairs, selectMethodPairs } from "./connectors.js";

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

describe("selectMethodPairs", () => {
  const ideal = {
    category: "bank_redirect",
    paymentMethod: "ideal",
    experience: "redirect_to_url",
    banks: ["ing", "bunq"],
    dimensions: { paymentMethod: "BankRedirect", paymentMethodType: "Ideal" },
  } as const;
  const entry = (
    category: string,
    type: string,
    criteria: string | null,
    rules: ReturnType<typeof rule>[],
  ): EligibilityEntry => ({
    payment_method: category,
    payment_method_types: [
      { payment_method_type: type, payment_method_criteria: criteria, criteria_rules: rules },
    ],
  });

  it("keeps the rules of the banks the payment lists, and the default", () => {
    const eligibility = [
      entry("bank_redirect", "ideal", "bank_name", [
        rule("ing", "stripe"),
        rule("knab", "onlyknab"),
        rule("default", "Adyen"),
      ]),
    ];
    expect(selectMethodPairs(eligibility, ideal)).toEqual([
      { paymentMethodType: "Ideal", connector: "adyen" },
      { paymentMethodType: "Ideal", connector: "stripe" },
    ]);
  });

  it("counts every bank rule when the payment lists no banks", () => {
    const eligibility = [entry("bank_redirect", "ideal", "bank_name", [rule("knab", "onlyknab")])];
    expect(selectMethodPairs(eligibility, { ...ideal, banks: [] })).toHaveLength(1);
  });

  it("matches the experience criteria by the wire experience or default", () => {
    const eligibility = [
      entry("pay_later", "klarna", "payment_experience", [
        rule("redirect_to_url", "stripe"),
        rule("invoke_sdk_client", "sdkonly"),
        rule("default", "adyen"),
      ]),
    ];
    const klarna = {
      category: "pay_later",
      paymentMethod: "klarna",
      experience: "redirect_to_url",
      banks: [],
      dimensions: { paymentMethod: "PayLater", paymentMethodType: "Klarna" },
    } as const;
    expect(selectMethodPairs(eligibility, klarna).map((pair) => pair.connector)).toEqual([
      "adyen",
      "stripe",
    ]);
  });

  it("unions every rule for another criteria and carries no type for a typeless method", () => {
    const eligibility = [
      entry("wallet", "ali_pay", null, [rule("x", "adyen"), rule("y", "stripe")]),
    ];
    const pairs = selectMethodPairs(eligibility, {
      category: "wallet",
      paymentMethod: "ali_pay",
      experience: "redirect_to_url",
      banks: [],
      dimensions: { paymentMethod: "Wallet", paymentMethodType: undefined },
    });
    expect(pairs).toEqual([
      { paymentMethodType: undefined, connector: "adyen" },
      { paymentMethodType: undefined, connector: "stripe" },
    ]);
  });

  it("has no pair for another category's entry of the same type name, or a missing entry", () => {
    const eligibility = [entry("wallet", "ideal", null, [rule("default", "stripe")])];
    expect(selectMethodPairs(eligibility, ideal)).toEqual([]);
    expect(selectMethodPairs([], ideal)).toEqual([]);
  });
});
