// SECURITY: tests that redactString and redactAttributes scrub exactly what doc 08 §6 requires.
import { describe, expect, it } from "vitest";

import { redactAttributes, redactString } from "./redact.js";
import { safe } from "./safe-string.js";

describe("redactString", () => {
  it("keeps scheme, host and path of a URL but drops user info, query and fragment", () => {
    expect(
      redactString("see https://user:pw@shop.example.com/checkout/page?token=1#frag now"),
    ).toBe("see https://shop.example.com/checkout/page now");
  });

  it("replaces JWTs", () => {
    expect(redactString("auth eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln failed")).toBe(
      "auth [JWT] failed",
    );
  });

  it("replaces client secrets and v2 tokens", () => {
    expect(redactString("pay_123_secret_abc")).toBe("[SECRET]");
    expect(redactString("token cs_live_xyz")).toBe("token [SECRET]");
  });

  it("replaces emails", () => {
    expect(redactString("id: jane.doe+x@example.co.uk")).toBe("id: [EMAIL]");
  });

  it("replaces card numbers, also when grouped", () => {
    expect(redactString("4242424242424242")).toBe("[PAN]");
    expect(redactString("4242 4242 4242 4242")).toBe("[PAN]");
    expect(redactString("4242-4242-4242-4242")).toBe("[PAN]");
  });

  it("replaces long mixed-case base64 but keeps hex hashes and ids", () => {
    expect(redactString("Abc123Abc123Abc123Abc123Abc123Abc123Abcd")).toBe("[B64]");
    expect(redactString("a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2")).toBe(
      "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
    );
  });

  it("truncates to 256 characters", () => {
    expect(redactString("a".repeat(300))).toHaveLength(256);
  });
});

describe("safe", () => {
  it("scrubs the value", () => {
    expect(safe("id: jane@example.com")).toBe("id: [EMAIL]");
  });
});

describe("redactAttributes", () => {
  it("keeps top-level keys even when they match the denylist", () => {
    expect(redactAttributes({ name: "card.element", email: 5 })).toEqual({
      name: "card.element",
      email: 5,
    });
  });

  it("redacts values under denylisted nested keys", () => {
    expect(
      redactAttributes({
        context: {
          cardNumber: "4111",
          expiry: "12/26",
          paymentToken: "tok",
          ip_address: "1.2.3.4",
          description: "hello",
        },
      }),
    ).toEqual({
      context: {
        cardNumber: "[REDACTED]",
        expiry: "[REDACTED]",
        paymentToken: "[REDACTED]",
        ip_address: "[REDACTED]",
        description: "hello",
      },
    });
  });

  it("scrubs free-form object keys", () => {
    expect(redactAttributes({ counts: { "4242424242424242": 1 } })).toEqual({
      counts: { "[PAN]": 1 },
    });
  });

  it("replaces 13+ digit integers and non-finite numbers", () => {
    expect(
      redactAttributes({ pan: 4_242_424_242_424_242, amount: 999, infinity: Infinity }),
    ).toEqual({ pan: "[PAN]", amount: 999, infinity: null });
  });

  it("drops values telemetry cannot carry", () => {
    expect(redactAttributes({ fn: () => 1, missing: undefined, big: 10n })).toEqual({});
  });

  it("recurses into arrays and replaces undefined items with null", () => {
    expect(redactAttributes({ list: [1, "x@y.co", undefined, true] })).toEqual({
      list: [1, "[EMAIL]", null, true],
    });
  });

  it("caps array and object width at 50 items", () => {
    const list = Array.from({ length: 51 }, (value, index) => index);
    const redacted = redactAttributes({ list });
    expect(redacted["list"]).toHaveLength(50);
  });

  it("cuts recursion at depth 5", () => {
    expect(redactAttributes({ deep: { l1: { l2: { l3: { l4: { l5: {} } } } } } })).toEqual({
      deep: { l1: { l2: { l3: { l4: { l5: "[DEPTH]" } } } } },
    });
  });

  it("redacts nested arrays of objects and cuts them at depth 5", () => {
    expect(redactAttributes({ list: [{ email: "a@b.co", ok: 1 }, [[[[[1]]]]]] })).toEqual({
      list: [{ email: "[REDACTED]", ok: 1 }, [[[["[DEPTH]"]]]]],
    });
  });

  it("keeps integers just under 1e12 and redacts exactly 1e12 and negatives", () => {
    expect(redactAttributes({ a: 999_999_999_999, b: 1e12, c: -1e12, d: 1.5e12 + 0.5 })).toEqual({
      a: 999_999_999_999,
      b: "[PAN]",
      c: "[PAN]",
      d: 1_500_000_000_000.5,
    });
  });

  it("marks cycles but allows the same object twice side by side", () => {
    interface Cyclic {
      self?: Cyclic;
    }
    const cyclic: Cyclic = {};
    cyclic.self = cyclic;
    expect(redactAttributes({ cyclic })).toEqual({ cyclic: { self: "[CYCLE]" } });

    const shared = { x: 1 };
    expect(redactAttributes({ pair: { left: shared, right: shared } })).toEqual({
      pair: { left: { x: 1 }, right: { x: 1 } },
    });
  });
});

describe("saved payment method data", () => {
  it("redacts nested keys that carry a payment token, a saved id, last4 or a holder name", () => {
    expect(
      redactAttributes({
        method: {
          payment_token: "7ebf443f-a050-4067-84e5-e6f6d4800aef", // gitleaks:allow
          paymentToken: "tok_1",
          savedPaymentMethodId: "7ebf443f-a050-4067-84e5-e6f6d4800aef", // gitleaks:allow
          saved_payment_method_id: "x",
          last4: "4242",
          last4_digits: "4242",
          holderName: "Jane Doe",
          card_holder_name: "Jane Doe",
          nickname: "Work card",
          brand: "visa",
        },
      }),
    ).toEqual({
      method: {
        payment_token: "[REDACTED]",
        paymentToken: "[REDACTED]",
        savedPaymentMethodId: "[REDACTED]",
        saved_payment_method_id: "[REDACTED]",
        last4: "[REDACTED]",
        last4_digits: "[REDACTED]",
        holderName: "[REDACTED]",
        card_holder_name: "[REDACTED]",
        nickname: "[REDACTED]",
        brand: "visa",
      },
    });
  });

  it("keeps the saved method count", () => {
    expect(redactAttributes({ "openpurchase.saved_method.count": 2 })).toEqual({
      "openpurchase.saved_method.count": 2,
    });
  });
});
