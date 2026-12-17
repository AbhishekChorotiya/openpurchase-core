// Tests for the wallet adapter table: each wallet's plan, gate, authorization and answers, read from the table the shared flow reads.
import { describe, expect, it } from "vitest";

import {
  APPLE_PAY_ROW,
  GOOGLE_PAY_ROW,
} from "../../api/requests/confirm/methods/wallet-registry.js";
import { markSensitive, revealSensitive } from "../../lib/sensitive.js";
import type { ChargeTotal } from "./charge-total.js";
import { isSupportedWallet, WALLET_ADAPTERS } from "./wallet-adapters.js";
import { appleEntry, googleEntry } from "./wallets-harness.js";

const messages = (code: string): string => `msg:${code}`;
const LABELS = { total: "Total", subtotal: "Subtotal", shipping: "Shipping", tax: "Tax" };
const CHARGE: ChargeTotal = { minor: 6540, amount: 6540, shipping: 0, tax: 0, exponent: 2 };
const TEST = { build: "test", publishableKey: "pk_prd_1" } as const;
const PRODUCTION = { build: "production", publishableKey: "pk_prd_1" } as const;
const sheetInput = (over: object = {}) => ({
  build: TEST,
  charge: CHARGE,
  needs: new Set<never>(),
  collect: {},
  labels: LABELS,
  confirmation: "auto" as const,
  ...over,
});

describe("wallet adapters", () => {
  it("lists the wallets that have a sheet runtime", () => {
    expect(Object.keys(WALLET_ADAPTERS)).toEqual(["google_pay", "apple_pay"]);
    expect(isSupportedWallet("google_pay")).toBe(true);
    expect(isSupportedWallet("apple_pay")).toBe(true);
    expect(isSupportedWallet("paypal")).toBe(false);
    expect(isSupportedWallet("toString")).toBe(false);
  });

  it("reads only its own wallet's entry and authorization", () => {
    expect(WALLET_ADAPTERS.google_pay.plan(appleEntry())).toBeUndefined();
    expect(WALLET_ADAPTERS.apple_pay.plan(googleEntry())).toBeUndefined();
    const apple = { paymentData: "{}", paymentMethod: { displayName: "", network: "", type: "" } };
    expect(
      WALLET_ADAPTERS.google_pay.open({
        wallet: "apple_pay",
        authorization: markSensitive({ ...apple, transactionIdentifier: "t" }),
      }),
    ).toBeUndefined();
  });

  describe("google_pay", () => {
    const adapter = WALLET_ADAPTERS.google_pay;
    const plan = adapter.plan(googleEntry());

    it("has the confirm row and quotes the price E3 sent", () => {
      expect(adapter.row).toBe(GOOGLE_PAY_ROW);
      expect(plan?.quote).toEqual({ totalPrice: "65.40", currencyCode: "USD" });
    });

    it("uses the test environment unless the build and the key say production, which needs a merchant id", () => {
      expect(plan?.gate(TEST)).toBeUndefined();
      expect(plan?.sheet(sheetInput()).payload).toMatchObject({ environment: "TEST" });
      expect(plan?.sheet(sheetInput({ build: PRODUCTION })).payload).toMatchObject({
        environment: "PRODUCTION",
      });
      const noMerchant = adapter.plan(
        googleEntry({ merchant_info: { merchant_id: null, merchant_name: "Shop" } }),
      );
      expect(noMerchant?.gate(PRODUCTION)).toBe("merchant_id_missing");
      expect(noMerchant?.gate(TEST)).toBeUndefined();
    });

    it("closes its sheet at the approval and keeps it open only for a declined card", () => {
      expect(adapter.closesAtApproval).toBe(true);
      const { answer } = adapter;
      expect(answer.ok().keepsSheet).toBe(false);
      expect(answer.error("network_timeout", messages).keepsSheet).toBe(false);
      expect(answer.onActionRequired().completion).toEqual({ transactionState: "SUCCESS" });
    });

    it("has no merchant validation", () => {
      expect(adapter.merchantSession).toBeUndefined();
    });
  });

  describe("apple_pay", () => {
    const adapter = WALLET_ADAPTERS.apple_pay;
    const plan = adapter.plan(appleEntry());

    it("has the confirm row and quotes the price E3 sent", () => {
      expect(adapter.row).toBe(APPLE_PAY_ROW);
      expect(plan?.quote).toEqual({ totalPrice: "65.40", currencyCode: "USD" });
      expect(plan?.gate(PRODUCTION)).toBeUndefined();
    });

    it("builds the sheet without an environment, and reports what it asks for", () => {
      const built = plan?.sheet(sheetInput({ collect: { email: true } }));
      expect(built?.payload).toMatchObject({
        wallet: "apple_pay",
        request: { requiredShippingContactFields: ["email"] },
      });
      expect(built?.payload).not.toHaveProperty("environment");
      expect(built?.contacts).toEqual({
        email: true,
        phone: false,
        billingAddress: false,
        shippingAddress: false,
      });
    });

    it("fails closed on a recurring request, and ignores the backend's null for it", () => {
      const withRecurring = (recurring: unknown) =>
        adapter
          .plan(
            appleEntry({
              payment_request_data: {
                ...appleEntry().paymentRequest,
                recurring_payment_request: recurring,
              },
            }),
          )
          ?.gate(TEST);
      expect(withRecurring({ payment_description: "x" })).toBe("recurring_unsupported");
      expect(withRecurring(null)).toBeUndefined();
    });

    it.each([
      ["no country", { country_code: "" }],
      ["no networks", { supported_networks: [] }],
    ])("fails closed on an entry with %s", (...[, extra]) => {
      const entry = appleEntry({
        payment_request_data: { ...appleEntry().paymentRequest, ...extra },
      });
      expect(adapter.plan(entry)?.gate(TEST)).toBe("incomplete");
    });

    it("keeps its sheet open until the payment ends, and closes it on every answer", () => {
      expect(adapter.closesAtApproval).toBe(false);
      const { answer } = adapter;
      expect(answer.ok()).toEqual({ completion: { status: "success" }, keepsSheet: false });
      expect(answer.error("network_timeout", messages)).toEqual({
        completion: {
          status: "failure",
          errors: [{ code: "unknown", message: "msg:network_timeout" }],
        },
        keepsSheet: false,
      });
      // The 3DS case is decided here: success, because the payment goes on and a failure would be a lie.
      expect(answer.onActionRequired().completion).toEqual({ status: "success" });
    });

    it("reads the fresh merchant session of the issued connector, and none for another or an empty one", () => {
      const read = adapter.merchantSession;
      const fresh = { ...appleEntry().merchantSession, nonce: "fresh" };
      const tokens = { entries: [appleEntry({ session_token_data: fresh })], unavailable: [] };
      expect(read?.(tokens, "stripe")).toEqual(fresh);
      expect(read?.(tokens, "adyen")).toBeUndefined();
      expect(read?.({ entries: [], unavailable: [] }, "stripe")).toBeUndefined();
    });

    it("turns the authorization into contacts and a token, without the token in the contacts", () => {
      const opened = adapter.open({
        wallet: "apple_pay",
        authorization: markSensitive({
          paymentData: '{"data":"tok_SENTINEL"}',
          paymentMethod: { displayName: "Visa", network: "Visa", type: "debit" },
          transactionIdentifier: "txn",
          shippingContact: { emailAddress: "a@example.test" },
        }),
      });
      if (opened === undefined) throw new Error("expected the Apple authorization to open");
      const contacts = revealSensitive(opened.contacts);
      expect(contacts).toMatchObject({ email: "a@example.test" });
      expect(JSON.stringify(contacts)).not.toContain("tok_SENTINEL");
      expect(revealSensitive(opened.token)).toMatchObject({
        wallet: "apple_pay",
        data: { transactionIdentifier: "txn" },
      });
      expect(JSON.stringify(revealSensitive(opened.token))).not.toContain("a@example.test");
    });
  });
});
