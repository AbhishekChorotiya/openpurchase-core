// Tests for the E1 saved methods reader: masking, mapping and tolerance of bad items.
import { describe, expect, it } from "vitest";

import { readPaymentMethodList } from "./payment-method-list.js";
import type { ContractIssue } from "../tolerant.js";

// The most saved methods the reader keeps.
const MAX_SAVED_METHODS = 200;

// 2026-12-15T00:00:00Z
const NOW = 1_797_292_800_000;

const item = (over: Record<string, unknown> = {}, card: Record<string, unknown> = {}) => ({
  payment_token: "tok_1",
  payment_method: "card",
  payment_method_type: "credit",
  default_payment_method_set: false,
  requires_cvv: true,
  payment_method_data: {
    card: {
      scheme: "Visa",
      last4_digits: "4242",
      expiry_month: "12",
      expiry_year: "2030",
      card_network: "Visa",
      card_holder_name: "Jane Doe",
      nick_name: "Work",
      card_isin: "424242",
      card_fingerprint: "fp_secret",
      ...card,
    },
  },
  ...over,
});

function read(saved: unknown, intentOver: Record<string, unknown> = {}) {
  const issues: ContractIssue[] = [];
  const list = readPaymentMethodList(
    {
      payment_methods_enabled: [],
      customer_payment_methods: saved,
      intent_data: {
        payment_id: "pay_1",
        status: "requires_payment_method",
        amount: 1,
        ...intentOver,
      },
    },
    (issue) => issues.push(issue),
    NOW,
  );
  return { list, issues };
}

describe("saved payment methods", () => {
  it("maps a card, never mirroring BIN, fingerprint or the scheme", () => {
    const { list, issues } = read([
      item({ last_used_at: "2026-12-01T10:00:00.000Z", default_payment_method_set: true }),
    ]);
    expect(list?.savedPaymentMethods).toEqual([
      {
        id: "tok_1",
        type: "card",
        card: {
          brand: "visa",
          last4: "4242",
          expiryMonth: 12,
          expiryYear: 2030,
          isExpired: false,
          holderName: "Jane Doe",
          nickname: "Work",
        },
        isDefault: true,
        lastUsedAt: "2026-12-01T10:00:00.000Z",
        requiresCvc: true,
      },
    ]);
    expect(JSON.stringify(list?.savedPaymentMethods)).not.toContain("424242");
    expect(JSON.stringify(list?.savedPaymentMethods)).not.toContain("fp_secret");
    expect(issues).toEqual([]);
  });

  it("keeps the wire payment_method_type privately, off the public method", () => {
    const { list } = read([item(), item({ payment_token: "tok_2", payment_method_type: null })]);
    expect(list?.savedFunding.get("tok_1")).toBe("credit");
    expect(list?.savedFunding.has("tok_2")).toBe(false);
    expect(JSON.stringify(list?.savedPaymentMethods)).not.toContain("credit");
  });

  it("reads a funding the SDK does not know as none and reports it", () => {
    const { list, issues } = read([item({ payment_method_type: "prepaid" })]);
    expect(list?.savedPaymentMethods).toHaveLength(1);
    expect(list?.savedFunding.has("tok_1")).toBe(false);
    expect(issues).toContainEqual({
      kind: "unknown_value",
      location: "customer_payment_methods.payment_method_type",
      value: "prepaid",
    });
  });

  it("normalizes a 2-digit year and a 1-digit month to numbers", () => {
    const { list } = read([item({}, { expiry_month: "3", expiry_year: "31" })]);
    expect(list?.savedPaymentMethods[0]?.card).toMatchObject({ expiryMonth: 3, expiryYear: 2031 });
  });

  it("is valid through the end of the expiry month, and expired after it", () => {
    const { list } = read([
      item({ payment_token: "this_month" }, { expiry_month: "12", expiry_year: "2026" }),
      item({ payment_token: "last_month" }, { expiry_month: "11", expiry_year: "2026" }),
    ]);
    expect(list?.savedPaymentMethods.map((method) => method.card?.isExpired)).toEqual([
      false,
      true,
    ]);
  });

  it("falls back from card_network to the scheme, and omits the brand when neither maps", () => {
    const { list, issues } = read([
      item({ payment_token: "a" }, { card_network: null, scheme: "american express" }),
      item({ payment_token: "b" }, { card_network: "Star", scheme: null }),
    ]);
    expect(list?.savedPaymentMethods.map((method) => method.card?.brand)).toEqual([
      "amex",
      undefined,
    ]);
    // SECURITY: the unmapped value itself is not reported.
    expect(issues).toEqual([
      {
        kind: "unknown_value",
        location: "customer_payment_methods.card_network",
        value: "unmapped",
      },
    ]);
  });

  it("caps the name fields at 128 characters and drops empty ones", () => {
    const { list } = read([item({}, { card_holder_name: "n".repeat(300), nick_name: "  " })]);
    expect(list?.savedPaymentMethods[0]?.card?.holderName).toHaveLength(128);
    expect(list?.savedPaymentMethods[0]?.card).not.toHaveProperty("nickname");
  });

  it("keeps the server order", () => {
    const { list } = read(["c", "a", "b"].map((token) => item({ payment_token: token })));
    expect(list?.savedPaymentMethods.map((method) => method.id)).toEqual(["c", "a", "b"]);
  });

  it("caps the list at 200 methods", () => {
    const many = Array.from({ length: MAX_SAVED_METHODS + 5 }, (value, index) =>
      item({ payment_token: `tok_${String(index)}` }),
    );
    expect(read(many).list?.savedPaymentMethods).toHaveLength(MAX_SAVED_METHODS);
  });

  it("drops a bad item and reports its path only, keeping the rest and the list", () => {
    const { list, issues } = read([
      item({ payment_token: "good" }),
      { payment_token: "secret_token_value", payment_method: "card" },
      item({ payment_token: "no_last4" }, { last4_digits: null }),
      item({ payment_token: "bad_expiry" }, { expiry_month: "13" }),
      item({ payment_token: "no_expiry" }, { expiry_year: null }),
      "not an object",
    ]);
    expect(list?.savedPaymentMethods.map((method) => method.id)).toEqual(["good"]);
    expect(issues).toHaveLength(5);
    expect(issues.every((issue) => issue.kind === "schema_mismatch")).toBe(true);
    expect(JSON.stringify(issues)).not.toContain("secret_token_value");
    expect(JSON.stringify(issues)).not.toContain("4242");
  });

  it("skips and reports a method that is not a card, without its value", () => {
    const { list, issues } = read([
      item({ payment_token: "w", payment_method: "wallet", payment_method_data: { wallet: {} } }),
      item({ payment_token: "no_data", payment_method_data: null }),
    ]);
    expect(list?.savedPaymentMethods).toEqual([]);
    expect(issues).toEqual([
      {
        kind: "unknown_value",
        location: "customer_payment_methods.payment_method",
        value: "unsupported",
      },
      {
        kind: "unknown_value",
        location: "customer_payment_methods.payment_method",
        value: "unsupported",
      },
    ]);
  });

  it("is empty when the backend omits the field, and fails E1 only for a non-array", () => {
    expect(read(undefined).list?.savedPaymentMethods).toEqual([]);
    const { list, issues } = read("nope");
    expect(list).toBeUndefined();
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "paymentMethodList", path: "customer_payment_methods" },
    ]);
  });

  it("reads the intent facts the confirm request needs", () => {
    expect(read([]).list?.intent).toEqual({
      hasMandate: false,
      hasMandatePayment: false,
      isGuest: false,
    });
    expect(
      read([], { payment_type: "new_mandate", mandate_payment: {}, is_guest_customer: true }).list
        ?.intent,
    ).toEqual({ hasMandate: true, hasMandatePayment: true, isGuest: true });
  });

  it.each([
    ["setup_mandate", {}, true],
    ["new_mandate", {}, true],
    ["normal", { mandate_payment: {} }, true],
    ["normal", {}, false],
    ["recurring_mandate", {}, false],
  ])("reads hasMandate for payment type %s with %j", (paymentType, over, hasMandate) => {
    expect(read([], { payment_type: paymentType, ...over }).list?.intent.hasMandate).toBe(
      hasMandate,
    );
  });
});
