// Tests for readPayment: the status/amount fields and the loosely read next_action.
import { describe, expect, it } from "vitest";

import { readPayment } from "./payment.js";
import type { ContractIssue } from "../tolerant.js";

function read(body: unknown) {
  const issues: ContractIssue[] = [];
  const update = readPayment(body, "confirmPayment", (issue) => issues.push(issue));
  return { update, issues };
}

const BASE = {
  payment_id: "pay_1",
  status: "requires_customer_action",
  amount: 10,
  currency: "USD",
};

describe("readPayment next_action", () => {
  it("reads the payload into the SDK's next action, ignoring fields the SDK does not know", () => {
    const { update, issues } = read({
      ...BASE,
      next_action: { type: "redirect_to_url", redirect_to_url: "https://bank.test/", extra: 1 },
    });
    expect(update?.nextAction).toEqual({ kind: "redirect", url: "https://bank.test/" });
    expect(issues).toEqual([]);
  });

  it("leaves nextAction out when next_action is missing or null", () => {
    expect(read(BASE).update).not.toHaveProperty("nextAction");
    expect(read({ ...BASE, next_action: null }).update).not.toHaveProperty("nextAction");
  });

  it("reports a schema mismatch when next_action has no type", () => {
    const { update, issues } = read({ ...BASE, next_action: { redirect_to_url: "x" } });
    expect(update).toBeUndefined();
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "confirmPayment", path: "next_action.type" },
    ]);
  });
});

describe("readPayment is_iframe_redirection_enabled", () => {
  it("reads true, and leaves false, null and absent out", () => {
    expect(read({ ...BASE, is_iframe_redirection_enabled: true }).update).toMatchObject({
      isIframeRedirectionEnabled: true,
    });
    const absent = [
      read({ ...BASE, is_iframe_redirection_enabled: false }),
      read({ ...BASE, is_iframe_redirection_enabled: null }),
      read(BASE),
    ];
    for (const { update } of absent) {
      expect(update).not.toHaveProperty("isIframeRedirectionEnabled");
    }
  });
});

describe("readPayment charge total", () => {
  it("reads net_amount, shipping_cost, order_tax_amount and surcharge as minor units", () => {
    const { update, issues } = read({
      ...BASE,
      net_amount: 1234,
      shipping_cost: 100,
      order_tax_amount: 24,
      surcharge_details: { surcharge_amount: 50, tax_amount: 10, surcharge_percentage: 1.5 },
    });
    expect(update).toMatchObject({
      amount: 10,
      netAmount: 1234,
      shippingCost: 100,
      orderTaxAmount: 24,
      surchargeAmount: 50,
      surchargeTaxAmount: 10,
    });
    expect(issues).toEqual([]);
  });

  it("leaves the total fields out when the backend sent nulls or nothing", () => {
    const recorded = read({
      ...BASE,
      net_amount: 10,
      shipping_cost: null,
      order_tax_amount: null,
      surcharge_details: null,
    }).update;
    expect(recorded).toMatchObject({ netAmount: 10 });
    for (const key of ["shippingCost", "orderTaxAmount", "surchargeAmount", "surchargeTaxAmount"]) {
      expect(recorded).not.toHaveProperty(key);
    }
    expect(read(BASE).update).not.toHaveProperty("netAmount");
  });

  it("drops a malformed total without failing the payment or reporting", () => {
    const { update, issues } = read({
      ...BASE,
      net_amount: "12",
      shipping_cost: 1.5,
      order_tax_amount: -1,
      surcharge_details: { surcharge_amount: "x" },
    });
    expect(update).toMatchObject({ status: "requires_customer_action", amount: 10 });
    for (const key of ["netAmount", "shippingCost", "orderTaxAmount", "surchargeAmount"]) {
      expect(update).not.toHaveProperty(key);
    }
    expect(issues).toEqual([]);
  });

  it("drops a malformed payment_method without failing the payment or reporting", () => {
    const { update, issues } = read({ ...BASE, payment_method: { kind: "card" } });
    expect(update).toMatchObject({ status: "requires_customer_action", amount: 10 });
    expect(update).not.toHaveProperty("paymentMethod");
    expect(issues).toEqual([]);
  });

  it("reads a named payment_method", () => {
    expect(read({ ...BASE, payment_method: "card" }).update).toMatchObject({
      paymentMethod: "card",
    });
  });
});
