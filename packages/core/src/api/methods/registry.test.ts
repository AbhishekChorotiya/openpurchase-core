import { describe, expect, it } from "vitest";

import type { PaymentsConfirmRequestWire } from "../wire/payments.js";
import {
  APPLE_PAY_ROW,
  CARD_ROW,
  findRedirectRow,
  findWalletRow,
  GOOGLE_PAY_ROW,
  listedKind,
  PAYPAL_ROW,
  REDIRECT_ROWS,
  type RedirectRow,
  type WalletRow,
} from "./registry.js";

// Keyed by the row's type, so a wallet added to `WalletRow` does not compile until it is checked here.
const WALLET_ROWS = Object.values({
  google_pay: GOOGLE_PAY_ROW,
  apple_pay: APPLE_PAY_ROW,
  paypal: PAYPAL_ROW,
} satisfies Record<WalletRow["type"], WalletRow>);

type Data = NonNullable<PaymentsConfirmRequestWire["payment_method_data"]>;
type VariantKeys<C extends RedirectRow["category"]> =
  NonNullable<Data[C]> extends infer Variant
    ? Variant extends unknown
      ? keyof Variant
      : never
    : never;

// Every variant the wire types name, by category: a row whose `variant` is not here, or a wire variant no row uses, fails.
const WIRE_VARIANTS = {
  bank_redirect: ["ideal", "eps", "przelewy24"],
  pay_later: ["klarna_redirect", "afterpay_clearpay_redirect"],
  wallet: ["paypal_redirect", "ali_pay_redirect"],
  card_redirect: ["knet", "benefit"],
} as const satisfies { [C in RedirectRow["category"]]: readonly VariantKeys<C>[] };

type WalletData = NonNullable<Data["wallet"]>;
type WalletVariant = WalletData extends infer Variant
  ? Variant extends unknown
    ? keyof Variant
    : never
  : never;

describe("REDIRECT_ROWS", () => {
  it("has the nine P0 methods, each once, keyed by category and type", () => {
    const keys = REDIRECT_ROWS.map(({ category, type }) => `${category}/${type}`);
    expect(keys).toEqual([
      "bank_redirect/ideal",
      "bank_redirect/eps",
      "bank_redirect/przelewy24",
      "pay_later/klarna",
      "pay_later/afterpay_clearpay",
      "wallet/paypal",
      "wallet/ali_pay",
      "card_redirect/knet",
      "card_redirect/benefit",
    ]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("names a variant of its own category's wire type, and every wire variant is used once", () => {
    for (const row of REDIRECT_ROWS) {
      const variants: readonly string[] = WIRE_VARIANTS[row.category];
      expect(variants).toContain(row.variant);
    }
    const used = REDIRECT_ROWS.map(({ category, variant }) => `${category}/${variant}`);
    const wire = Object.entries(WIRE_VARIANTS).flatMap(([category, variants]) =>
      variants.map((variant) => `${category}/${variant}`),
    );
    expect([...used].sort()).toEqual([...wire].sort());
  });

  it("has a skeleton that is its category and variant, empty", () => {
    for (const row of REDIRECT_ROWS) {
      expect(row.skeleton).toEqual({ [row.category]: { [row.variant]: {} } });
    }
  });

  it("runs only the redirect experience, sent for the methods the old SDK sent it for", () => {
    for (const row of REDIRECT_ROWS) {
      expect([row.kind, row.wireExperience]).toEqual(["redirect", "redirect_to_url"]);
    }
    expect(
      REDIRECT_ROWS.filter(({ sendExperience }) => sendExperience).map(({ type }) => type),
    ).toEqual(["klarna", "afterpay_clearpay", "paypal"]);
  });

  it("carries the config dimension values, and none for the type of ali_pay", () => {
    for (const { dimensions } of REDIRECT_ROWS) {
      expect(dimensions.paymentMethod).toMatch(/^[A-Z][A-Za-z]+$/);
      expect(dimensions.paymentMethodType ?? "AliPay").toMatch(/^[A-Z][A-Za-z0-9]+$/);
    }
    expect(REDIRECT_ROWS.find(({ type }) => type === "ali_pay")?.dimensions).toEqual({
      paymentMethod: "Wallet",
      paymentMethodType: undefined,
    });
  });
});

describe("CARD_ROW", () => {
  it("is the card, with no dimensions of its own, and in no other table", () => {
    expect([CARD_ROW.kind, CARD_ROW.category, CARD_ROW.type]).toEqual(["card", "card", "card"]);
    expect(CARD_ROW.dimensions).toBeUndefined();
    expect(findRedirectRow(CARD_ROW.category, CARD_ROW.type)).toBeUndefined();
    expect(findWalletRow(CARD_ROW.category, CARD_ROW.type)).toBeUndefined();
  });
});

describe("the wallet rows", () => {
  it("name a variant of the wire's wallet data", () => {
    const variants: WalletVariant[] = WALLET_ROWS.map((row) => row.variant);
    expect(variants).toEqual(["google_pay", "apple_pay", "paypal_sdk"]);
  });

  it("are found by their category and type, and by nothing else", () => {
    expect(findWalletRow("wallet", "apple_pay")).toBe(APPLE_PAY_ROW);
    expect(findWalletRow("wallet", "google_pay")).toBe(GOOGLE_PAY_ROW);
    expect(findWalletRow("wallet", "paypal")).toBe(PAYPAL_ROW);
    expect(findWalletRow("wallet", "ali_pay")).toBeUndefined();
    expect(findWalletRow("card", "google_pay")).toBeUndefined();
    expect(WALLET_ROWS.map((row) => row.kind)).toEqual(["wallet", "wallet", "wallet"]);
  });

  it("carry the config dimension values and run the SDK experience", () => {
    expect(APPLE_PAY_ROW.dimensions).toEqual({
      paymentMethod: "Wallet",
      paymentMethodType: "ApplePay",
    });
    expect(GOOGLE_PAY_ROW.dimensions).toEqual({
      paymentMethod: "Wallet",
      paymentMethodType: "GooglePay",
    });
    expect(WALLET_ROWS.map((row) => row.wireExperience)).toEqual(
      Array(3).fill("invoke_sdk_client"),
    );
  });

  it("share a key with a redirect row only for PayPal, which differs in experience and variant", () => {
    for (const row of [APPLE_PAY_ROW, GOOGLE_PAY_ROW]) {
      expect(findRedirectRow(row.category, row.type)).toBeUndefined();
    }
    const redirect = findRedirectRow("wallet", "paypal");
    expect(redirect?.wireExperience).toBe("redirect_to_url");
    expect(redirect?.variant).toBe("paypal_redirect");
    expect(redirect?.dimensions).toEqual(PAYPAL_ROW.dimensions);
    expect([PAYPAL_ROW.wireExperience, PAYPAL_ROW.variant]).toEqual([
      "invoke_sdk_client",
      "paypal_sdk",
    ]);
  });

  it("send the experience only for PayPal", () => {
    expect(WALLET_ROWS.filter((row) => row.sendExperience)).toEqual([PAYPAL_ROW]);
  });
});

describe("listedKind", () => {
  it("is the card for the card category whatever the type: credit and debit fold into it", () => {
    for (const type of ["card", "credit", "debit", "Credit", "unexpected"]) {
      expect(listedKind("card", type)).toBe("card");
    }
  });

  it("is a redirect for a redirect row, by its exact category and type", () => {
    expect(listedKind("bank_redirect", "ideal")).toBe("redirect");
    expect(listedKind("wallet", "ali_pay")).toBe("redirect");
    expect(listedKind("bank_redirect", "klarna")).toBe("unsupported");
  });

  it("lists PayPal as a redirect and the other wallets as wallets", () => {
    expect(listedKind("wallet", "paypal")).toBe("redirect");
    expect(listedKind("wallet", "google_pay")).toBe("wallet");
    expect(listedKind("wallet", "apple_pay")).toBe("wallet");
  });

  it("is unsupported for a method the SDK has no flow for", () => {
    expect(listedKind("bank_debit", "sepa")).toBe("unsupported");
    expect(listedKind("unheard_of", "thing")).toBe("unsupported");
  });
});
