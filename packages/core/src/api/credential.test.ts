// Tests for parseCredential.
import { describe, expect, it } from "vitest";

import { IntegrationError } from "../errors/integration-error.js";
import {
  credentialResourceId,
  parseCredential,
  parsePaymentMethodSessionCredential,
} from "./credential.js";
import {
  PUBLISHABLE_KEY,
  SESSION_ID,
  SESSION_TOKEN,
  sdkAuthorization,
  tokenWith,
} from "./readers/v2/session.fixtures.js";

const KEY = { publishableKey: "pk_snd_123" };

const TOKENS = {
  good: "cGF5bWVudF9pZD1wYXlfMSxjbGllbnRfc2VjcmV0PXBheV8xX3NlY3JldF9hYmMscHJvZmlsZV9pZD1wcl8xLHB1Ymxpc2hhYmxlX2tleT1wa19zbmRfMTIz",
  spaced:
    "cGF5bWVudF9pZCA9IHBheV8xICwgY2xpZW50X3NlY3JldCA9IHBheV8xX3NlY3JldF9hYmMgLCBwcm9maWxlX2lkID0gcHJfMSAsIHB1Ymxpc2hhYmxlX2tleT1wa19zbmRfMTIz",
  wrongKey:
    "cGF5bWVudF9pZD1wYXlfMSxjbGllbnRfc2VjcmV0PXBheV8xX3NlY3JldF9hYmMscHJvZmlsZV9pZD1wcl8xLHB1Ymxpc2hhYmxlX2tleT1wa19zbmRfb3RoZXI=",
  noProfile:
    "cGF5bWVudF9pZD1wYXlfMSxjbGllbnRfc2VjcmV0PXBheV8xX3NlY3JldF9hYmMscHVibGlzaGFibGVfa2V5PXBrX3NuZF8xMjM=", // gitleaks:allow
  noPaymentId:
    "Y2xpZW50X3NlY3JldD1wYXlfNzdfc2VjcmV0X2FiYyxwcm9maWxlX2lkPXByXzEscHVibGlzaGFibGVfa2V5PXBrX3NuZF8xMjM=",
  noSeparator: "anVzdG9uZWZpZWxk",
};

describe("parseCredential with clientSecret", () => {
  it("extracts the payment id", () => {
    const credential = parseCredential({ clientSecret: "pay_123_secret_abc" }, KEY); // gitleaks:allow
    expect(credential).toEqual({
      type: "clientSecret",
      paymentId: "pay_123",
      clientSecret: "pay_123_secret_abc", // gitleaks:allow
    });
  });

  it("splits on the last _secret_, like the backend", () => {
    expect(parseCredential({ clientSecret: "pay_a_secret_b_secret_c" }, KEY).paymentId).toBe(
      "pay_a_secret_b",
    );
  });

  it("rejects v2 client secrets", () => {
    expect(() => parseCredential({ clientSecret: "cs_live_abc" }, KEY)).toThrow(IntegrationError);
  });

  it("rejects a malformed client secret", () => {
    expect(() => parseCredential({ clientSecret: "pay_123" }, KEY)).toThrow(IntegrationError);
  });
});

describe("parseCredential with sdkAuthorization", () => {
  it("parses a valid token", () => {
    const credential = parseCredential({ sdkAuthorization: TOKENS.good }, KEY);
    expect(credential).toEqual({
      type: "sdkAuthorization",
      paymentId: "pay_1",
      token: TOKENS.good,
      hasPaymentIdInToken: true,
    });
  });

  it("trims spaces around keys and values", () => {
    expect(parseCredential({ sdkAuthorization: TOKENS.spaced }, KEY).paymentId).toBe("pay_1");
  });

  it("falls back to the client secret for the payment id", () => {
    expect(parseCredential({ sdkAuthorization: TOKENS.noPaymentId }, KEY).paymentId).toBe("pay_77");
  });

  it("says whether the token carries its own payment id (E2 needs it)", () => {
    expect(parseCredential({ sdkAuthorization: TOKENS.good }, KEY)).toMatchObject({
      hasPaymentIdInToken: true,
    });
    expect(parseCredential({ sdkAuthorization: TOKENS.noPaymentId }, KEY)).toMatchObject({
      hasPaymentIdInToken: false,
    });
  });

  it("rejects a token made for another publishable key", () => {
    expect(() => parseCredential({ sdkAuthorization: TOKENS.wrongKey }, KEY)).toThrow(
      /different publishable key/,
    );
  });

  it("rejects tokens with missing fields, bad pairs or bad base64", () => {
    for (const token of [TOKENS.noProfile, TOKENS.noSeparator, "%%%"]) {
      expect(() => parseCredential({ sdkAuthorization: token }, KEY)).toThrow(IntegrationError);
    }
  });
});

describe("parseCredential input shape", () => {
  it("requires exactly one of clientSecret and sdkAuthorization", () => {
    expect(() => parseCredential({}, KEY)).toThrow(IntegrationError);
    expect(() =>
      parseCredential({ clientSecret: "pay_1_secret_a", sdkAuthorization: TOKENS.good }, KEY),
    ).toThrow(IntegrationError);
  });
});

describe("credentialResourceId", () => {
  it("is the payment id of a payment credential and the session id of a session's", () => {
    expect(credentialResourceId(parseCredential({ clientSecret: "pay_9_secret_a" }, KEY))).toBe(
      "pay_9",
    );
    expect(
      credentialResourceId(
        parsePaymentMethodSessionCredential({ sdkAuthorization: SESSION_TOKEN }, KEY),
      ),
    ).toBe(SESSION_ID);
  });
});

describe("the payment-method session credential", () => {
  const key = { publishableKey: PUBLISHABLE_KEY };

  it("parses a token that names the session", () => {
    expect(parsePaymentMethodSessionCredential({ sdkAuthorization: SESSION_TOKEN }, key)).toEqual({
      type: "paymentMethodSession",
      resource: { kind: "paymentMethodSession", id: SESSION_ID },
      token: SESSION_TOKEN,
    });
  });

  it("is the session's even when the token also carries a payment id", () => {
    const token = tokenWith({ payment_id: "pay_1", payment_method_session_id: SESSION_ID });
    expect(parsePaymentMethodSessionCredential({ sdkAuthorization: token }, key)).toMatchObject({
      type: "paymentMethodSession",
    });
    // ... and so it never starts a payment session.
    expect(() => parseCredential({ sdkAuthorization: token }, key)).toThrow(
      /use initPaymentMethodSession/,
    );
  });

  it("refuses a payment's token, with its own entry point in the message", () => {
    for (const token of [TOKENS.good, TOKENS.noPaymentId]) {
      expect(() => parsePaymentMethodSessionCredential({ sdkAuthorization: token }, key)).toThrow(
        /^initPaymentMethodSession\(\): .*payment-method session/,
      );
    }
  });

  it("refuses a payment-method session's token on initPaymentSession", () => {
    expect(() => parseCredential({ sdkAuthorization: SESSION_TOKEN }, key)).toThrow(
      IntegrationError,
    );
    expect(() => parseCredential({ sdkAuthorization: SESSION_TOKEN }, key)).toThrow(
      /^initPaymentSession\(\)/,
    );
  });

  it("keeps a v1 token without payment_id working (the secret names the payment)", () => {
    expect(parseCredential({ sdkAuthorization: TOKENS.noPaymentId }, KEY)).toMatchObject({
      type: "sdkAuthorization",
      paymentId: "pay_77",
      hasPaymentIdInToken: false,
    });
  });

  it("refuses ids that could select another route", () => {
    for (const id of ["../x", "a/b", "a?b=1", "a#b", "a%2fb", "a b", "", "x".repeat(129)]) {
      expect(() =>
        parsePaymentMethodSessionCredential(
          { sdkAuthorization: tokenWith({ payment_method_session_id: id }) },
          key,
        ),
      ).toThrow(IntegrationError);
    }
  });

  it("refuses a token for another publishable key, a malformed one and missing fields", () => {
    expect(() =>
      parsePaymentMethodSessionCredential(
        { sdkAuthorization: SESSION_TOKEN },
        { publishableKey: "pk_snd_other" },
      ),
    ).toThrow(/different publishable key/);
    for (const token of [
      "%%%",
      TOKENS.noSeparator,
      sdkAuthorization({ payment_method_session_id: SESSION_ID, publishable_key: PUBLISHABLE_KEY }),
    ]) {
      expect(() => parsePaymentMethodSessionCredential({ sdkAuthorization: token }, key)).toThrow(
        /^initPaymentMethodSession\(\): `sdkAuthorization` is not a valid/,
      );
    }
  });

  it("is never made from a client secret (v2 `cs_` is not supported)", () => {
    expect(() => parseCredential({ clientSecret: "cs_v2_abc" }, key)).toThrow(IntegrationError);
  });
});
