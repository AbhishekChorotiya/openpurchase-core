// Tests for the E1 intent prefill holder.
import { describe, expect, it } from "vitest";

import { revealSensitive } from "../../lib/sensitive.js";
import type { PaymentMethodListIntentDataWire } from "../wire/client-payment-methods-list.js";
import { readIntentPrefill, type SensitiveIntentPrefill } from "./intent-prefill.js";

const intent = (
  over: Partial<PaymentMethodListIntentDataWire> = {},
): PaymentMethodListIntentDataWire => ({
  payment_id: "pay_1",
  status: "requires_payment_method",
  amount: 1,
  ...over,
});

const value = (prefill: SensitiveIntentPrefill, path: string) => {
  const found = prefill.get(path);
  return found === undefined ? undefined : revealSensitive(found);
};

describe("readIntentPrefill", () => {
  it("flattens allowlisted roots to dotted paths", () => {
    const prefill = readIntentPrefill(
      intent({
        email: "a@example.test",
        billing: {
          address: { first_name: "Ada", line1: "1 Road", line2: null },
          phone: { number: "5551234", country_code: "+1" },
          email: "b@example.test",
        },
        shipping: { address: { city: "Paris" } },
      }),
    );
    expect(value(prefill, "email")).toBe("a@example.test");
    expect(value(prefill, "billing.address.first_name")).toBe("Ada");
    expect(value(prefill, "billing.phone.country_code")).toBe("+1");
    expect(value(prefill, "billing.email")).toBe("b@example.test");
    expect(value(prefill, "shipping.address.city")).toBe("Paris");
    expect(prefill.has("billing.address.line2")).toBe(false);
    expect(prefill.size).toBe(7);
  });

  it("skips empty, non-string, long and non-allowlisted values", () => {
    const withExtraKey = {
      ...intent({
        email: "   ",
        billing: { address: { line1: "x".repeat(513), line2: 5, city: ["a"], zip: "ok" } },
      }),
      customer_id: "cus_1",
    };
    const prefill = readIntentPrefill(withExtraKey);
    expect([prefill.size, prefill.has("billing.address.zip")]).toEqual([1, true]);
    expect(prefill.has("customer_id")).toBe(false);
  });

  it("ignores odd and prototype keys", () => {
    const billing: unknown = JSON.parse(
      '{"__proto__":{"x":"v"},"constructor":"v","a.b":"v","address":{"prototype":"v","city":"ok"}}',
    );
    const prefill = readIntentPrefill(intent({ billing }));
    expect(prefill.size).toBe(1);
    expect(prefill.has("billing.address.city")).toBe(true);
  });

  it("caps depth and entry count", () => {
    const deep = { a: { b: { c: { d: "too deep" } } } };
    expect(readIntentPrefill(intent({ billing: deep })).size).toBe(0);
    const many = Object.fromEntries(Array.from({ length: 100 }, (unused, i) => [`k${i}`, "v"]));
    expect(readIntentPrefill(intent({ billing: many })).size).toBe(64);
  });

  it("redacts itself and clears", () => {
    const prefill = readIntentPrefill(intent({ email: "sentinel@example.test" }));
    expect(JSON.stringify({ prefill })).toBe('{"prefill":"[redacted]"}');
    expect(String(prefill)).toBe("[redacted]");
    expect(Object.keys(prefill)).toEqual([]);
    prefill.clear();
    expect(prefill.has("email")).toBe(false);
    expect(prefill.get("email")).toBeUndefined();
  });
});
