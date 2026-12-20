// Checks the SDK's confirm request body types against the pinned backend spec: the request itself, then one check per
// variant the SDK writes into `payment_method_data` (new card, saved card, each wallet, each redirect method of the registry).
import type {
  CustomerAcceptanceWire,
  PaymentExperienceWire,
  PaymentMethodDataWire,
  PaymentMethodWire,
  PaymentsConfirmRequestNotInSpec,
  PaymentsConfirmRequestWire,
  WalletTokenWire,
} from "@openpurchase/core/api/wire/payments";

import type { CheckRequest, Expect } from "../compare.js";
import type { SpecSchemas } from "../spec.js";

// The payload of one variant (`{ key: payload }`) of a union of single-key objects.
type Variant<Union, Key extends string> =
  Union extends Record<Key, infer Payload> ? Payload : never;

type Wire<Family extends keyof PaymentMethodDataWire> = NonNullable<PaymentMethodDataWire[Family]>;
// The listed paths under one key, relative to it.
type Under<Prefix extends string> = PaymentsConfirmRequestNotInSpec extends infer Path
  ? Path extends `${Prefix}.${infer Rest}`
    ? Rest
    : never
  : never;
type SpecData<Name extends keyof SpecSchemas> = SpecSchemas[Name];

// The whole request. The wire body is a subset of the spec's: server-owned fields are never sent (ADR-006), and the
// spec marks server-filled card fields as required, so those stay optional in the SDK's types.
export type PaymentsConfirmRequestCheck = Expect<
  CheckRequest<
    SpecSchemas["PaymentsConfirmRequest"],
    PaymentsConfirmRequestWire,
    PaymentsConfirmRequestNotInSpec
  >
>;

export type PaymentMethodCheck = Expect<
  CheckRequest<SpecSchemas["PaymentMethod"], PaymentMethodWire>
>;

export type PaymentExperienceCheck = Expect<
  CheckRequest<SpecSchemas["PaymentExperience"], PaymentExperienceWire>
>;

export type CustomerAcceptanceCheck = Expect<
  CheckRequest<SpecSchemas["CustomerAcceptance"], CustomerAcceptanceWire>
>;

// A new card, and a saved card (the vault's token with its security code).
export type NewCardCheck = Expect<CheckRequest<SpecData<"Card">, Wire<"card">>>;
export type SavedCardCheck = Expect<CheckRequest<SpecData<"CardToken">, Wire<"card_token">>>;

// The billing details the form engine collects, next to the method's own data.
export type BillingCheck = Expect<CheckRequest<SpecData<"Address">, Wire<"billing">>>;

// Each wallet: the variant a sheet's token is written into.
export type GooglePayCheck = Expect<
  CheckRequest<SpecData<"GooglePayWalletData">, Variant<WalletTokenWire, "google_pay">>
>;
export type ApplePayCheck = Expect<
  CheckRequest<SpecData<"ApplePayWalletData">, Variant<WalletTokenWire, "apple_pay">>
>;
export type PaypalSdkCheck = Expect<
  CheckRequest<SpecData<"PayPalWalletData">, Variant<WalletTokenWire, "paypal_sdk">>
>;

// Each redirect method of the registry (`REDIRECT_ROWS`): the row's `skeleton` is typed against these wire unions, so a row
// without a check here cannot exist.
type SpecBankRedirect = SpecData<"BankRedirectData">;
type WireBankRedirect = Wire<"bank_redirect">;
export type IdealCheck = Expect<
  CheckRequest<Variant<SpecBankRedirect, "ideal">, Variant<WireBankRedirect, "ideal">>
>;
export type EpsCheck = Expect<
  CheckRequest<Variant<SpecBankRedirect, "eps">, Variant<WireBankRedirect, "eps">>
>;
export type Przelewy24Check = Expect<
  CheckRequest<
    Variant<SpecBankRedirect, "przelewy24">,
    Variant<WireBankRedirect, "przelewy24">,
    Under<"payment_method_data.bank_redirect.przelewy24">
  >
>;

type SpecPayLater = SpecData<"PayLaterData">;
type WirePayLater = Wire<"pay_later">;
export type KlarnaRedirectCheck = Expect<
  CheckRequest<Variant<SpecPayLater, "klarna_redirect">, Variant<WirePayLater, "klarna_redirect">>
>;
export type AfterpayClearpayRedirectCheck = Expect<
  CheckRequest<
    Variant<SpecPayLater, "afterpay_clearpay_redirect">,
    Variant<WirePayLater, "afterpay_clearpay_redirect">
  >
>;

type SpecWallet = SpecData<"WalletData">;
type WireWallet = Wire<"wallet">;
export type PaypalRedirectCheck = Expect<
  CheckRequest<Variant<SpecWallet, "paypal_redirect">, Variant<WireWallet, "paypal_redirect">>
>;
export type AliPayRedirectCheck = Expect<
  CheckRequest<Variant<SpecWallet, "ali_pay_redirect">, Variant<WireWallet, "ali_pay_redirect">>
>;

type SpecCardRedirect = SpecData<"CardRedirectData">;
type WireCardRedirect = Wire<"card_redirect">;
export type KnetCheck = Expect<
  CheckRequest<Variant<SpecCardRedirect, "knet">, Variant<WireCardRedirect, "knet">>
>;
export type BenefitCheck = Expect<
  CheckRequest<Variant<SpecCardRedirect, "benefit">, Variant<WireCardRedirect, "benefit">>
>;
