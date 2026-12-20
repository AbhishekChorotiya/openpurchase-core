// Tests for the v2 payment-method session readers: retrieve, the list and the tokenize answer.
import { describe, expect, it } from "vitest";

import { readPaymentMethodSession } from "./payment-method-session.js";
import { readSessionMethodList } from "./session-method-list.js";
import { readTokenizeResult } from "./tokenize-result.js";
import { collect, listBody, SENSITIVE, sessionBody, tokenizedBody } from "./session.fixtures.js";

describe("readPaymentMethodSession", () => {
  it("reads the expiry, the storage and the tokens", () => {
    const { issues, report } = collect();
    expect(readPaymentMethodSession(sessionBody(), report)).toEqual({
      expiresAt: "2026-12-20T10:15:00.000Z",
      storage: "persistent",
      tokens: ["token_old"],
    });
    expect(issues).toEqual([]);
  });

  it("has no tokens when the session holds none", () => {
    expect(
      readPaymentMethodSession(sessionBody({ associated_payment_methods: null }), collect().report),
    ).toMatchObject({ tokens: [] });
  });

  it("reads a storage it does not know as volatile and reports it", () => {
    const { issues, report } = collect();
    expect(
      readPaymentMethodSession(sessionBody({ storage_type: "forever" }), report),
    ).toMatchObject({ storage: "volatile" });
    expect(issues).toEqual([{ kind: "unknown_value", location: "storage_type", value: "forever" }]);
  });

  it("is unusable without an id, an unreadable expiry or a non-object", () => {
    for (const body of [
      { ...sessionBody(), id: undefined },
      sessionBody({ expires_at: "soon" }),
      "nope",
      undefined,
    ]) {
      const { issues, report } = collect();
      expect(readPaymentMethodSession(body, report)).toBeUndefined();
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ kind: "schema_mismatch" });
    }
  });
});

describe("readSessionMethodList", () => {
  it("keeps every connector entry with its required fields, and drops the customer's saved methods", () => {
    const list = readSessionMethodList(listBody(), collect().report);
    expect(list?.methods).toHaveLength(2);
    expect(list?.methods[0]).toMatchObject({
      type: "card",
      subtype: "credit",
      requiredFields: [
        {
          path: "payment_method_data.billing.address.country",
          fieldType: { user_country: { options: ["US", "DE"] } },
        },
        { path: "payment_method_data.billing.address.first_name", fieldType: "text" },
      ],
    });
    const text = JSON.stringify(list);
    expect(text).not.toContain(SENSITIVE.savedToken);
    expect(text).not.toContain("customer_payment_methods");
    expect(text).not.toContain("1111");
  });

  it("is unusable without the list", () => {
    const { issues, report } = collect();
    expect(readSessionMethodList({ customer_payment_methods: [] }, report)).toBeUndefined();
    expect(issues).toEqual([
      {
        kind: "schema_mismatch",
        endpoint: "listPaymentMethodSessionMethods",
        path: "payment_methods_enabled",
      },
    ]);
  });
});

describe("readTokenizeResult", () => {
  it("returns the token, the card summary and the storage, and nothing else", () => {
    const result = readTokenizeResult(tokenizedBody(), collect().report);
    expect(result).toEqual({
      kind: "tokenized",
      token: "token_new",
      card: { brand: "Visa", last4: "4242", expiryMonth: "12", expiryYear: "2030" },
      storage: "persistent",
    });
    // The allowlist: no holder name, ISIN, fingerprint, stored-CVC details, client secret or the session's other tokens.
    const text = JSON.stringify(result);
    for (const value of Object.values(SENSITIVE)) expect(text).not.toContain(value);
    expect(text).not.toContain("token_old");
  });

  it("takes the last token and leaves the brand out when the backend names none", () => {
    const body = tokenizedBody({
      associated_payment_methods: [
        { payment_method_token: { type: "single_use", data: "token_a" } },
        { payment_method_token: { type: "single_use", data: "token_b" } },
      ],
    });
    expect(readTokenizeResult(body, collect().report)).toMatchObject({ token: "token_b" });
    const noBrand = tokenizedBody({
      payment_method_data: {
        card: { last4_digits: "4242", expiry_month: "01", expiry_year: "2031" },
      },
    });
    const result = readTokenizeResult(noBrand, collect().report);
    expect(result).toMatchObject({ kind: "tokenized" });
    expect(Object.hasOwn(result && "card" in result ? result.card : {}, "brand")).toBe(false);
  });

  it("is not a success without the card summary or a token, and a missing authentication is not success by itself", () => {
    for (const body of [
      tokenizedBody({ payment_method_data: null }),
      tokenizedBody({ payment_method_data: { card: { last4_digits: "4242" } } }),
      tokenizedBody({ associated_payment_methods: [] }),
      tokenizedBody({ associated_payment_methods: null }),
      tokenizedBody({
        associated_payment_methods: [{ payment_method_token: { type: "x", data: "" } }],
      }),
    ]) {
      const { issues, report } = collect();
      expect(readTokenizeResult(body, report)).toBeUndefined();
      expect(issues).toEqual([
        {
          kind: "schema_mismatch",
          endpoint: "confirmPaymentMethodSession",
          path: "payment_method_data.card",
        },
      ]);
    }
  });

  it("is next_action_unsupported material when a next action or a failed authentication is present", () => {
    for (const extra of [
      { next_action: { type: "redirect_to_url", redirect_to_url: "https://x.test" } },
      { authentication_details: { status: "requires_customer_action" } },
      { authentication_details: { status: "failed" } },
    ]) {
      expect(readTokenizeResult(tokenizedBody(extra), collect().report)).toEqual({
        kind: "next_action",
      });
    }
    expect(
      readTokenizeResult(
        tokenizedBody({ authentication_details: { status: "succeeded" }, next_action: null }),
        collect().report,
      ),
    ).toMatchObject({ kind: "tokenized" });
  });

  it("reads an unknown storage as volatile", () => {
    expect(
      readTokenizeResult(tokenizedBody({ storage_type: "x" }), collect().report),
    ).toMatchObject({
      storage: "volatile",
    });
  });
});
