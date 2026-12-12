// Tests for readPayment: the status/amount fields and the loosely read next_action.
import { describe, expect, it } from "vitest";

import { readPayment } from "./payment.js";
import type { ContractIssue } from "./tolerant.js";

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
  it("keeps the payload as sent, including fields the SDK does not know", () => {
    const { update, issues } = read({
      ...BASE,
      next_action: { type: "redirect_to_url", redirect_to_url: "https://bank.test/", extra: 1 },
    });
    expect(update?.nextAction).toEqual({
      type: "redirect_to_url",
      redirect_to_url: "https://bank.test/",
      extra: 1,
    });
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
