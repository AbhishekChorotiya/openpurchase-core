// Tests for the wallet adapter table: each wallet's plan, gate, authorization and answers, read from the table the shared flow reads.
import { describe, expect, it } from "vitest";

import { APPLE_PAY_ROW, GOOGLE_PAY_ROW, PAYPAL_ROW } from "../../../api/methods/registry.js";
import { toOpError } from "../../../api/failures/map-api-failure.js";
import type { PaymentSummary } from "../../../domain/payment.js";
import { markSensitive, revealSensitive } from "../../../lib/brand.js";
import type { ChargeTotal } from "../sheet/charge-total.js";
import { WALLET_ADAPTERS } from "./wallet-adapters.js";
import {
  appleEntry,
  googleEntry,
  paypalEntry,
  ORDER_REPLY,
} from "../sheet/wallet-entries.fixtures.js";

const messages = (code: string): string => `msg:${code}`;
const LABELS = { total: "Total", subtotal: "Subtotal", shipping: "Shipping", tax: "Tax" };
const CHARGE: ChargeTotal = { minor: 6540, amount: 6540, shipping: 0, tax: 0, exponent: 2 };
const CHARGE_PAYMENT: PaymentSummary = {
  id: "pay_1",
  status: "requires_payment_method",
  amount: 6540,
  currency: "USD",
  kind: "payment",
};
const TEST = { build: "test", publishableKey: "pk_prd_1" } as const;
const PRODUCTION = { build: "production", publishableKey: "pk_prd_1" } as const;
const sheetInput = (over: object = {}) => ({
  build: TEST,
  charge: CHARGE,
  currency: "USD",
  needs: new Set<never>(),
  collect: {},
  labels: LABELS,
  confirmation: "auto" as const,
  ...over,
});

describe("wallet adapters", () => {
  it("lists the wallets that have a sheet runtime", () => {
    expect(Object.keys(WALLET_ADAPTERS)).toEqual(["google_pay", "apple_pay", "paypal"]);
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

    it("reports only the four asked contacts, not Google's per-address phone flags", () => {
      const built = plan?.sheet(
        sheetInput({ needs: new Set(["billingPhone", "shippingPhone"]), collect: { email: true } }),
      );
      expect(built?.contacts).toStrictEqual({
        email: true,
        phone: true,
        billingAddress: true,
        shippingAddress: true,
      });
    });

    it("turns the authorization into contacts and a token that keeps no contact", () => {
      const opened = adapter.open({
        wallet: "google_pay",
        authorization: markSensitive({
          paymentMethodData: {
            type: "CARD",
            description: "Visa •••• 1111",
            info: {
              cardNetwork: "VISA",
              cardDetails: "1111",
              cardFundingSource: "CREDIT",
              billingAddress: { name: "Jane Doe", address1: "1 Main St" },
            },
            tokenizationData: { type: "PAYMENT_GATEWAY", token: "tok_SENTINEL" },
          },
          email: "a@example.test",
        }),
      });
      if (opened === undefined) throw new Error("expected the Google authorization to open");
      const contacts = revealSensitive(opened.contacts);
      expect(contacts).toMatchObject({ email: "a@example.test", billing: { line1: "1 Main St" } });
      expect(JSON.stringify(contacts)).not.toContain("tok_SENTINEL");
      expect(revealSensitive(opened.token)).toEqual({
        wallet: "google_pay",
        data: {
          type: "CARD",
          description: "Visa •••• 1111",
          info: { cardNetwork: "VISA", cardDetails: "1111", cardFundingSource: "CREDIT" },
          tokenizationData: { type: "PAYMENT_GATEWAY", token: "tok_SENTINEL" },
        },
      });
      expect(JSON.stringify(revealSensitive(opened.token))).not.toContain("1 Main St");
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

    it("fails closed on a recurring request", () => {
      const entry = appleEntry();
      const recurring = { ...entry, sheet: { ...entry.sheet, isRecurring: true } };
      expect(adapter.plan(recurring)?.gate(TEST)).toBe("recurring_unsupported");
      expect(plan?.gate(TEST)).toBeUndefined();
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

  describe("paypal", () => {
    const adapter = WALLET_ADAPTERS.paypal;
    const plan = adapter.plan(paypalEntry());
    const authorization = (orderId: string) => ({
      wallet: "paypal" as const,
      authorization: markSensitive({ orderId }),
    });

    it("runs from the entry that asks for an order, and reads only its own", () => {
      expect(adapter.row).toBe(PAYPAL_ROW);
      expect(adapter.entryFlow).toBe("order");
      expect(adapter.plan(googleEntry())).toBeUndefined();
      expect(WALLET_ADAPTERS.google_pay.plan(paypalEntry())).toBeUndefined();
    });

    it("quotes no price, only the entry's currency, and refuses tax", () => {
      expect(plan?.quote).toEqual({ currencyCode: "USD", refusesTax: true });
      const noCurrency = adapter.plan(paypalEntry({ currency: null }));
      expect(noCurrency?.quote).toEqual({ refusesTax: true });
      expect(plan?.gate(PRODUCTION)).toBeUndefined();
    });

    it("builds the page's sheet from the build only, and asks for no contact", () => {
      const built = plan?.sheet(sheetInput());
      expect(built?.payload).toEqual({
        wallet: "paypal",
        environment: "TEST",
        clientId: paypalEntry().clientId,
        currency: "USD",
      });
      expect(built?.contacts).toEqual({
        email: false,
        phone: false,
        billingAddress: false,
        shippingAddress: false,
      });
      // The same rule as every wallet: the build and a production key.
      expect(
        plan?.sheet(sheetInput({ build: { build: "production", publishableKey: "pk_snd_1" } }))
          .payload,
      ).toMatchObject({ environment: "TEST" });
      expect(plan?.sheet(sheetInput({ build: PRODUCTION })).payload).toMatchObject({
        environment: "PRODUCTION",
      });
      expect(adapter.canFillContacts).toBe(false);
    });

    it("turns the authorization of the issued order into its token, with no contacts", () => {
      const opened = adapter.open(authorization("ORDER_1"), "ORDER_1");
      if (opened === undefined) throw new Error("expected the PayPal authorization to open");
      expect(revealSensitive(opened.token)).toEqual({
        wallet: "paypal",
        data: { orderId: "ORDER_1" },
      });
      expect(revealSensitive(opened.contacts)).toEqual({});
    });

    it("refuses another order id, a missing order and another wallet's authorization", () => {
      expect(adapter.open(authorization("ORDER_2"), "ORDER_1")).toBeUndefined();
      expect(adapter.open(authorization("ORDER_1"), undefined)).toBeUndefined();
      expect(
        adapter.open(
          {
            wallet: "apple_pay",
            authorization: markSensitive({
              paymentData: "{}",
              paymentMethod: { displayName: "", network: "", type: "" },
              transactionIdentifier: "t",
            }),
          },
          "ORDER_1",
        ),
      ).toBeUndefined();
    });

    it("reads an order only from an answer that carries one", () => {
      const read = adapter.readOrder;
      expect(read?.(ORDER_REPLY)).toBe("ORDER_1");
      expect(read?.({ status: "requires_confirmation" })).toBeUndefined();
      expect(WALLET_ADAPTERS.google_pay.readOrder).toBeUndefined();
      expect(WALLET_ADAPTERS.apple_pay.readOrder).toBeUndefined();
    });

    it("has a neutral answer that only says whether the payment went through", () => {
      expect(adapter.closesAtApproval).toBe(true);
      const { answer } = adapter;
      expect(answer.ok()).toEqual({ completion: { isOk: true }, keepsSheet: false });
      expect(answer.error("network_timeout", messages).completion).toEqual({ isOk: false });
      expect(answer.onActionRequired().completion).toEqual({ isOk: true });
      const result = { status: "succeeded" as const, payment: CHARGE_PAYMENT };
      expect(answer.fromResult(result, messages).completion).toEqual({ isOk: true });
      const declined = {
        status: "requires_payment_method" as const,
        payment: CHARGE_PAYMENT,
        error: toOpError("card_declined", messages),
      };
      expect(answer.fromResult(declined, messages).completion).toEqual({ isOk: false });
      expect(adapter.merchantSession).toBeUndefined();
    });
  });
});
