// Tests for the E3 and E9 readers, over a recorded sandbox response (placeholder values) and hand-built variants.
import { describe, expect, it } from "vitest";

import sample from "./session-tokens.fixtures.json" with { type: "json" };
import {
  MAX_SESSION_TOKEN_ENTRIES,
  readPostSessionTokens,
  readSessionTokens,
} from "./session-tokens.js";
import type { ContractIssue } from "../tolerant.js";

function read(body: unknown) {
  const issues: ContractIssue[] = [];
  return { tokens: readSessionTokens(body, (issue) => issues.push(issue)), issues };
}

function recorded(walletName: string): Record<string, unknown> {
  const found = sample.session_token.find(({ wallet_name: name }) => name === walletName);
  if (found === undefined) throw new Error(`the sample has no ${walletName} entry`);
  return found;
}

function objectAt(entry: Record<string, unknown>, key: string): object {
  const value = entry[key];
  if (typeof value !== "object" || value === null) throw new Error(`the sample has no ${key}`);
  return value;
}

function firstOf(entry: Record<string, unknown>, key: string): object {
  const list = entry[key];
  const first: unknown = Array.isArray(list) ? list[0] : undefined;
  if (typeof first !== "object" || first === null) throw new Error(`the sample has no ${key}`);
  return first;
}

const recordedGoogle = recorded("google_pay");
const recordedApple = recorded("apple_pay");
const recordedPaypal = recorded("paypal");
const envelope = (...entries: unknown[]) => ({ payment_id: "pay_1", session_token: entries });
const withConnector = (entry: object, connector: string) => ({ ...entry, connector });
const withNextAction = (entry: object, action: unknown) => ({
  ...entry,
  sdk_next_action: { next_action: action, should_block_confirm: null },
});
const without = (entry: Record<string, unknown>, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(entry).filter(([name]) => name !== key));

describe("readSessionTokens on the recorded response", () => {
  it("reads the three wallets, sorted by connector then wallet", () => {
    const { tokens, issues } = read(sample);
    expect(issues).toEqual([]);
    expect(tokens?.unavailable).toEqual([]);
    expect(tokens?.entries.map(({ wallet, connector }) => [wallet, connector])).toEqual([
      ["paypal", "paypal"],
      ["apple_pay", "stripe"],
      ["google_pay", "stripe"],
    ]);
  });

  it("maps Apple's entry to the SDK's sheet and keeps the merchant session as sent", () => {
    const apple = read(sample).tokens?.entries.find(({ wallet }) => wallet === "apple_pay");
    expect(apple).toEqual({
      wallet: "apple_pay",
      connector: "stripe",
      flow: "direct",
      merchantSession: recordedApple["session_token_data"],
      sheet: {
        countryCode: "US",
        currencyCode: "USD",
        totalLabel: "applepay",
        totalAmount: "65.40",
        merchantCapabilities: ["supports3DS"],
        supportedNetworks: ["visa", "masterCard", "amex", "discover"],
        requiredBillingContactFields: [],
        requiredShippingContactFields: [],
        isRecurring: false,
      },
    });
  });

  it("maps Google's entry to camelCase and a generic tokenization record, leaving secrets out", () => {
    const google = read(sample).tokens?.entries.find(({ wallet }) => wallet === "google_pay");
    expect(google).toEqual({
      wallet: "google_pay",
      connector: "stripe",
      flow: "direct",
      sheet: {
        merchantName: "stripe",
        merchantId: "mock_merchant_id",
        isShippingAddressRequired: false,
        isShippingPhoneRequired: false,
        isEmailRequired: false,
        allowedPaymentMethods: [
          {
            type: "CARD",
            allowedAuthMethods: ["PAN_ONLY", "CRYPTOGRAM_3DS"],
            allowedCardNetworks: ["AMEX", "DISCOVER", "INTERAC", "JCB", "MASTERCARD", "VISA"],
            billingAddressRequired: false,
            isBillingPhoneRequired: false,
            tokenizationType: "PAYMENT_GATEWAY",
            tokenizationParameters: {
              gateway: "stripe",
              "stripe:version": "2018-10-31",
              "stripe:publishableKey": "mock_stripe:publishableKey",
            },
          },
        ],
        countryCode: "US",
        currencyCode: "USD",
        totalPrice: "65.40",
      },
    });
  });

  it("renames the other tokenization parameters and leaves out the backend's nulls", () => {
    const method = firstOf(recordedGoogle, "allowed_payment_methods");
    const entry = {
      ...recordedGoogle,
      allowed_payment_methods: [
        {
          ...method,
          tokenization_specification: {
            type: "PAYMENT_GATEWAY",
            parameters: {
              gateway: "adyen",
              gateway_merchant_id: "m1",
              protocol_version: "ECv2",
              "stripe:version": null,
            },
          },
        },
      ],
    };
    const google = read(envelope(entry)).tokens?.entries[0];
    expect(google?.wallet === "google_pay" && google.sheet.allowedPaymentMethods[0]).toMatchObject({
      tokenizationParameters: {
        gateway: "adyen",
        gatewayMerchantId: "m1",
        protocolVersion: "ECv2",
      },
    });
    expect(JSON.stringify(google)).not.toContain("null");
    expect(JSON.stringify(google)).not.toContain("stripe:version");
  });

  it("reads the PayPal client id from session_token, with currency and intent", () => {
    const paypal = read(sample).tokens?.entries.find(({ wallet }) => wallet === "paypal");
    expect(paypal).toEqual({
      wallet: "paypal",
      connector: "paypal",
      flow: "order",
      clientId: recordedPaypal["session_token"],
      currency: "USD",
      intent: "capture",
    });
  });
});

describe("readSessionTokens per-entry reading", () => {
  it("keeps one entry per connector of a wallet and sorts them by name, whatever the response order", () => {
    const forward = read(
      envelope(
        withConnector(recordedApple, "adyen"),
        withConnector(recordedApple, "stripe"),
        withConnector(recordedApple, "checkout"),
      ),
    );
    const reversed = read(
      envelope(
        withConnector(recordedApple, "checkout"),
        withConnector(recordedApple, "stripe"),
        withConnector(recordedApple, "adyen"),
      ),
    );
    const names = forward.tokens?.entries.map(({ connector }) => connector);
    expect(names).toEqual(["adyen", "checkout", "stripe"]);
    expect(reversed.tokens).toEqual(forward.tokens);
  });

  it("reports no_session_token_received as unavailable without a wallet", () => {
    const { tokens, issues } = read(envelope({ wallet_name: "no_session_token_received" }));
    expect(tokens).toEqual({ entries: [], unavailable: [{ reason: "no_session_token" }] });
    expect(issues).toEqual([]);
  });

  it("drops an unknown wallet, reports it, and keeps the others", () => {
    const { tokens, issues } = read(
      envelope({ wallet_name: "future_wallet", version: "2" }, recordedPaypal),
    );
    expect(tokens?.entries.map(({ wallet }) => wallet)).toEqual(["paypal"]);
    expect(issues).toEqual([
      { kind: "unknown_value", location: "session_token[].wallet_name", value: "future_wallet" },
    ]);
  });

  it("drops wallets the backend defines but the SDK does not support, without a report", () => {
    const { tokens, issues } = read(
      envelope(
        { wallet_name: "samsung_pay" },
        { wallet_name: "klarna" },
        { wallet_name: "click_to_pay" },
        recordedPaypal,
      ),
    );
    expect(tokens?.entries.map(({ wallet }) => wallet)).toEqual(["paypal"]);
    expect(issues).toEqual([]);
  });

  it("drops a malformed entry with a path-only report and keeps the others", () => {
    const brokenGoogle = without(recordedGoogle, "merchant_info");
    const { tokens, issues } = read(envelope(brokenGoogle, recordedApple, recordedPaypal));
    expect(tokens?.entries.map(({ wallet }) => wallet)).toEqual(["paypal", "apple_pay"]);
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "sessionTokens", path: "session_token[].merchant_info" },
    ]);
    expect(JSON.stringify(issues)).not.toContain("stripe");
  });

  it("drops an entry without a wallet_name or that is not an object", () => {
    const { tokens, issues } = read(envelope({ connector: "stripe" }, "apple_pay", null));
    expect(tokens).toEqual({ entries: [], unavailable: [] });
    expect(issues).toHaveLength(3);
    expect(issues[0]).toEqual({
      kind: "schema_mismatch",
      endpoint: "sessionTokens",
      path: "session_token[].wallet_name",
    });
  });

  it("reports a schema mismatch for a response without the entries array", () => {
    const { tokens, issues } = read({ payment_id: "pay_1", session_token: "none" });
    expect(tokens).toBeUndefined();
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "sessionTokens", path: "session_token" },
    ]);
    expect(read(undefined).tokens).toBeUndefined();
  });

  it("reads at most the capped number of entries", () => {
    const entries = [...Array(MAX_SESSION_TOKEN_ENTRIES + 5).keys()].map((index) =>
      withConnector(recordedPaypal, `connector_${String(index).padStart(3, "0")}`),
    );
    expect(read(envelope(...entries)).tokens?.entries).toHaveLength(MAX_SESSION_TOKEN_ENTRIES);
  });
});

describe("readSessionTokens unavailable entries", () => {
  it("marks a delayed Apple Pay entry", () => {
    const { tokens } = read(
      envelope({
        ...recordedApple,
        connector: "trustpay",
        delayed_session_token: true,
        session_token_data: null,
      }),
    );
    expect(tokens?.unavailable).toEqual([
      { wallet: "apple_pay", connector: "trustpay", reason: "delayed_session" },
    ]);
  });

  it("reads both untagged Google Pay variants: the full sheet and the delayed marker", () => {
    const delayed = {
      wallet_name: "google_pay",
      delayed_session_token: true,
      connector: "payme",
      sdk_next_action: { next_action: "confirm" },
    };
    const { tokens, issues } = read(envelope(recordedGoogle, delayed));
    expect(tokens?.entries.map(({ wallet }) => wallet)).toEqual(["google_pay"]);
    expect(tokens?.unavailable).toEqual([
      { wallet: "google_pay", connector: "payme", reason: "delayed_session" },
    ]);
    expect(issues).toEqual([]);
  });

  it("marks Apple Pay without a merchant session, with a third-party SDK secret, or without a usable request", () => {
    const withoutSession = without(recordedApple, "session_token_data");
    const withoutRequest = without(recordedApple, "payment_request_data");
    const request = objectAt(recordedApple, "payment_request_data");
    const { tokens } = read(
      envelope(
        withoutSession,
        { ...recordedApple, connector: "b", session_token_data: null },
        { ...recordedApple, connector: "c", session_token_data: {} },
        { ...recordedApple, connector: "d", session_token_data: { secrets: { display: "x" } } },
        { ...withoutRequest, connector: "e" },
        {
          ...recordedApple,
          connector: "f",
          payment_request_data: { ...request, country_code: "" },
        },
        {
          ...recordedApple,
          connector: "g",
          payment_request_data: { ...request, supported_networks: [] },
        },
      ),
    );
    expect(tokens?.entries).toEqual([]);
    expect(tokens?.unavailable.map(({ connector, reason }) => [connector, reason])).toEqual([
      ["b", "no_session_token"],
      ["c", "no_session_token"],
      ["d", "third_party_sdk"],
      ["e", "incomplete"],
      ["f", "incomplete"],
      ["g", "incomplete"],
      ["stripe", "no_session_token"],
    ]);
  });

  it("reads a recurring request as a flag, and ignores the backend's null for it", () => {
    const request = objectAt(recordedApple, "payment_request_data");
    const recurring = (value: unknown) =>
      read(
        envelope({
          ...recordedApple,
          payment_request_data: { ...request, recurring_payment_request: value },
        }),
      ).tokens?.entries[0];
    const flag = (entry: ReturnType<typeof recurring>) =>
      entry?.wallet === "apple_pay" && entry.sheet.isRecurring;
    expect(flag(recurring({ payment_description: "x" }))).toBe(true);
    expect(flag(recurring(null))).toBe(false);
  });

  it("marks eligibility_check and deny as unavailable without reporting a contract issue", () => {
    const { tokens, issues } = read(
      envelope(
        withNextAction(withConnector(recordedApple, "a"), "eligibility_check"),
        withNextAction(withConnector(recordedGoogle, "b"), {
          deny: { message: "blocked", code: "x" },
        }),
        withNextAction(withConnector(recordedPaypal, "c"), "eligibility_check"),
      ),
    );
    expect(tokens?.entries).toEqual([]);
    expect(tokens?.unavailable).toEqual([
      { wallet: "apple_pay", connector: "a", reason: "eligibility_check" },
      { wallet: "google_pay", connector: "b", reason: "denied" },
      { wallet: "paypal", connector: "c", reason: "eligibility_check" },
    ]);
    expect(issues).toEqual([]);
    expect(JSON.stringify(tokens)).not.toContain("blocked");
  });

  it("reports an unknown next action and marks the entry unavailable", () => {
    const { tokens, issues } = read(envelope(withNextAction(recordedPaypal, "teleport")));
    expect(tokens?.unavailable).toEqual([
      { wallet: "paypal", connector: "paypal", reason: "unsupported_next_action" },
    ]);
    expect(issues).toEqual([
      {
        kind: "unknown_value",
        location: "session_token[].sdk_next_action.next_action",
        value: "teleport",
      },
    ]);
  });

  it("marks a PayPal entry without a client id", () => {
    const { tokens } = read(envelope({ ...recordedPaypal, session_token: "" }));
    expect(tokens?.unavailable).toEqual([
      { wallet: "paypal", connector: "paypal", reason: "incomplete" },
    ]);
  });
});

const postBase = { payment_id: "pay_1", status: "requires_confirmation" };

describe("readPostSessionTokens", () => {
  const readPost = (body: unknown) => {
    const issues: ContractIssue[] = [];
    return { result: readPostSessionTokens(body, (issue) => issues.push(issue)), issues };
  };

  it("reads the order id of invoke_sdk_client when it says to confirm", () => {
    const { result, issues } = readPost({
      ...postBase,
      next_action: {
        type: "invoke_sdk_client",
        next_action_data: { next_action: "confirm", order_id: "ORDER-1" },
      },
    });
    expect(result).toEqual({ status: "requires_confirmation", orderId: "ORDER-1" });
    expect(issues).toEqual([]);
  });

  it("gives no order id for another next action, whatever the id", () => {
    const { result } = readPost({
      ...postBase,
      next_action: {
        type: "invoke_sdk_client",
        next_action_data: { next_action: "complete_authorize", order_id: "ORDER-1" },
      },
    });
    expect(result).toEqual({ status: "requires_confirmation" });
  });

  it("returns no order id when next_action is absent, null or another type", () => {
    for (const nextAction of [undefined, null, { type: "redirect_to_url", url: "x" }]) {
      const { result } = readPost({ ...postBase, next_action: nextAction });
      expect(result).toEqual({ status: "requires_confirmation" });
    }
  });

  it("keeps a next action that is not a string out, and an empty order id", () => {
    const { result } = readPost({
      ...postBase,
      next_action: {
        type: "invoke_sdk_client",
        next_action_data: { next_action: { deny: {} }, order_id: "" },
      },
    });
    expect(result).toEqual({ status: "requires_confirmation" });
  });

  it("reports an invoke_sdk_client without its data and an unknown status", () => {
    const missing = readPost({ ...postBase, next_action: { type: "invoke_sdk_client" } });
    expect(missing.result).toBeUndefined();
    expect(missing.issues).toEqual([
      {
        kind: "schema_mismatch",
        endpoint: "postSessionTokens",
        path: "next_action.next_action_data",
      },
    ]);

    const unknown = readPost({ ...postBase, status: "brand_new" });
    expect(unknown.result).toEqual({ status: "processing" });
    expect(unknown.issues).toEqual([
      { kind: "unknown_value", location: "status", value: "brand_new" },
    ]);
  });

  it("reports a response without a payment id", () => {
    const { result, issues } = readPost({ status: "requires_confirmation" });
    expect(result).toBeUndefined();
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "postSessionTokens", path: "payment_id" },
    ]);
  });
});
