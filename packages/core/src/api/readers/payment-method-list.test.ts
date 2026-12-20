// Tests for readPaymentMethodList.
import { describe, expect, it } from "vitest";

import type {
  ClientPaymentMethodsListWire,
  PaymentMethodListIntentDataWire,
  ResponsePaymentMethodsEnabledForClientWire,
} from "../wire/client-payment-methods-list.js";
import { readPaymentMethodList } from "./payment-method-list.js";
import type { ContractIssue } from "../tolerant.js";

// 2026-12-15T00:00:00Z
const NOW = 1_797_292_800_000;

const intent = (
  over: Partial<PaymentMethodListIntentDataWire> = {},
): PaymentMethodListIntentDataWire => ({
  payment_id: "pay_123",
  status: "requires_payment_method",
  amount: 1000,
  ...over,
});

const card = (
  over: Partial<ResponsePaymentMethodsEnabledForClientWire> = {},
): ResponsePaymentMethodsEnabledForClientWire => ({
  payment_method: "card",
  payment_method_type: "credit",
  customer_acceptance_support: "supported",
  ...over,
});

function read(body: ClientPaymentMethodsListWire) {
  const issues: ContractIssue[] = [];
  const list = readPaymentMethodList(body, (issue) => issues.push(issue), NOW);
  return { list, issues };
}

describe("readPaymentMethodList", () => {
  it("maps the payment summary, normalizing the expiry", () => {
    const { list, issues } = read({
      payment_methods_enabled: [card()],
      intent_data: intent({
        currency: "USD",
        merchant_name: "Acme",
        return_url: "https://merchant.example/done",
        expires_on: "2026-12-07 10:00:00.0",
      }),
    });
    expect(list?.payment).toEqual({
      id: "pay_123",
      status: "requires_payment_method",
      amount: 1000,
      kind: "payment",
      currency: "USD",
      merchantName: "Acme",
      returnUrl: "https://merchant.example/done",
      expiresAt: "2026-12-07T10:00:00.000Z",
    });
    expect(issues).toEqual([]);
  });

  it("omits an unreadable expiry", () => {
    const { list } = read({
      payment_methods_enabled: [card()],
      intent_data: intent({ expires_on: "garbage" }),
    });
    expect(list?.payment).not.toHaveProperty("expiresAt");
  });

  it("merges credit and debit into one card entry", () => {
    const { list } = read({
      payment_methods_enabled: [
        card({ payment_method_type: "credit", card_networks: ["Visa"] }),
        card({
          payment_method_type: "debit",
          card_networks: ["Mastercard", "Visa"],
          customer_acceptance_support: "unsupported",
        }),
        card({
          payment_method: "wallet",
          payment_method_type: "apple_pay",
          payment_experience: ["invoke_sdk_client"],
          customer_acceptance_support: "unsupported",
        }),
      ],
      intent_data: intent(),
    });
    expect(list?.paymentMethods).toEqual([
      {
        type: "card",
        category: "card",
        kind: "card",
        saveSupport: "some-connectors",
        experience: [],
        cardNetworks: ["Visa", "Mastercard"],
      },
      {
        type: "apple_pay",
        category: "wallet",
        kind: "wallet",
        saveSupport: "no",
        experience: ["sdk"],
      },
    ]);
  });

  it("sets each method's kind from the registry: PayPal lists as a redirect, the rest of the unknown as unsupported", () => {
    const method = (category: string, type: string) =>
      card({
        payment_method: category,
        payment_method_type: type,
        customer_acceptance_support: "unsupported",
      });
    const { list } = read({
      payment_methods_enabled: [
        method("bank_redirect", "ideal"),
        method("wallet", "paypal"),
        method("wallet", "google_pay"),
        method("bank_debit", "sepa"),
        method("bank_redirect", "klarna"),
      ],
      intent_data: intent(),
    });
    expect(list?.paymentMethods.map(({ type, kind }) => [type, kind])).toEqual([
      ["ideal", "redirect"],
      ["paypal", "redirect"],
      ["google_pay", "wallet"],
      ["sepa", "unsupported"],
      ["klarna", "unsupported"],
    ]);
  });

  it("calls any entry of the card category the card, whatever its type or casing, with its networks", () => {
    const { list } = read({
      payment_methods_enabled: [
        card({ payment_method_type: "Credit", card_networks: ["Visa"] }),
        card({ payment_method_type: "prepaid", card_networks: ["Mastercard"] }),
      ],
      intent_data: intent(),
    });
    expect(list?.paymentMethods).toMatchObject([
      { type: "card", kind: "card", cardNetworks: ["Visa", "Mastercard"] },
    ]);
    expect(list?.cardNetworksByType).toEqual({ credit: ["Visa"], prepaid: ["Mastercard"] });
  });

  it("falls back to processing for an unknown status and reports it", () => {
    const { list, issues } = read({
      payment_methods_enabled: [card()],
      intent_data: intent({ status: "brand_new_status" }),
    });
    expect(list?.payment.status).toBe("processing");
    expect(issues).toEqual([
      { kind: "unknown_value", location: "intent_data.status", value: "brand_new_status" },
    ]);
  });

  it("skips and reports unknown experiences, keeps flows without an SDK flow out", () => {
    const { list, issues } = read({
      payment_methods_enabled: [
        card({
          payment_method: "wallet",
          payment_method_type: "paypal",
          payment_experience: ["redirect_to_url", "link_wallet", "weird_thing"],
        }),
      ],
      intent_data: intent(),
    });
    expect(list?.paymentMethods[0]?.experience).toEqual(["redirect"]);
    expect(issues).toEqual([
      {
        kind: "unknown_value",
        location: "payment_methods_enabled.payment_experience",
        value: "weird_thing",
      },
    ]);
  });

  it("treats unknown save support as no and reports it", () => {
    const { list, issues } = read({
      payment_methods_enabled: [card({ customer_acceptance_support: "maybe" })],
      intent_data: intent(),
    });
    expect(list?.paymentMethods[0]?.saveSupport).toBe("no");
    expect(issues).toEqual([
      {
        kind: "unknown_value",
        location: "payment_methods_enabled.customer_acceptance_support",
        value: "maybe",
      },
    ]);
  });

  it("classifies the payment kind", () => {
    const kindOf = (over: Partial<PaymentMethodListIntentDataWire>) =>
      read({ payment_methods_enabled: [card()], intent_data: intent(over) }).list?.payment.kind;
    expect(kindOf({})).toBe("payment");
    expect(kindOf({ payment_type: "setup_mandate" })).toBe("setup");
    expect(kindOf({ payment_type: "recurring_mandate" })).toBe("recurring");
    expect(kindOf({ payment_type: "new_mandate" })).toBe("payment-and-save");
    expect(kindOf({ setup_future_usage: "off_session" })).toBe("payment-and-save");
    expect(kindOf({ mandate_payment: {} })).toBe("payment-and-save");
  });

  it("keeps card networks per wire type before the card types merge", () => {
    const { list } = read({
      payment_methods_enabled: [
        card({ payment_method_type: "credit", card_networks: ["Visa", "Mastercard"] }),
        card({ payment_method_type: "debit", card_networks: ["Visa", "Star"] }),
        { ...card(), payment_method: "wallet", payment_method_type: "paypal" },
      ],
      intent_data: intent(),
    });
    expect(list?.cardNetworksByType).toEqual({
      credit: ["Visa", "Mastercard"],
      debit: ["Visa", "Star"],
    });
    expect(list?.paymentMethods.find((m) => m.type === "card")?.cardNetworks).toEqual([
      "Visa",
      "Mastercard",
      "Star",
    ]);
  });

  it("reads the intent prefill and keeps it out of JSON", () => {
    const { list, issues } = read({
      payment_methods_enabled: [card()],
      intent_data: intent({
        email: "sentinel-root@example.test",
        billing: {
          address: { city: "SentinelCity" },
          phone: null,
          email: "sentinel-b@example.test",
        },
      }),
    });
    expect(issues).toEqual([]);
    expect(list?.prefill.has("email")).toBe(true);
    expect(list?.hasEmail).toBe(true);
    expect(list?.prefill.has("billing.address.city")).toBe(true);
    expect(JSON.stringify(list)).not.toContain("sentinel");
    expect(JSON.stringify(list)).not.toContain("SentinelCity");
  });

  it("returns undefined and reports a schema mismatch for an unusable body", () => {
    const issues: ContractIssue[] = [];
    const list = readPaymentMethodList({ unexpected: true }, (issue) => issues.push(issue), NOW);
    expect(list).toBeUndefined();
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "paymentMethodList", path: "payment_methods_enabled" },
    ]);
  });
});
