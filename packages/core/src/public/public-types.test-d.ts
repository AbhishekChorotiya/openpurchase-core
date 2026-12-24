// Type-level tests for the public session and element types (checked by `tsc`; vitest does not run them).
import { describe, expectTypeOf, it } from "vitest";

import type {
  AddressElement,
  AddressElementChangeEvent,
  AddressElementOptions,
  CardElement,
  CardFieldElement,
  CardNumberElement,
  ConfirmParams,
  ConfirmResult,
  Elements,
  WalletApproveEvent,
  WalletCancelEvent,
  WalletClickEvent,
  ExpressCheckoutElement,
  WalletOptions,
  WalletReadyEvent,
  WalletUpdateOptions,
  FormErrors,
  FormField,
  FormFieldError,
  FormFieldRule,
  FormSchema,
  FormValues,
  FetchFormSchemaOptions,
  NewPaymentMethodInput,
  OpenPurchase,
  PaymentElement,
  PaymentElementChangeEvent,
  PaymentElementOptions,
  PaymentElementUpdateOptions,
  PaymentMethodInput,
  PaymentMethodSession,
  PaymentMethodSessionOptions,
  PaymentMethodSessionSnapshot,
  TokenizationElements,
  PaymentSession,
  PaymentSessionErrorEvent,
  PaymentSessionOptions,
  PaymentSessionSnapshot,
  SessionCredential,
  PaymentStatus,
  PaymentStatusChangeEvent,
  TokenizeParams,
  TokenizeResult,
} from "@openpurchase/core/public";

describe("public session types", () => {
  it("types subscribe, getSnapshot and the events", () => {
    expectTypeOf<PaymentSession["subscribe"]>().toEqualTypeOf<
      (listener: () => void) => () => void
    >();
    expectTypeOf<PaymentSession["getSnapshot"]>().returns.toEqualTypeOf<PaymentSessionSnapshot>();
    expectTypeOf<PaymentStatusChangeEvent>().toEqualTypeOf<{
      readonly status: PaymentStatus;
      readonly previous: PaymentStatus;
    }>();
    // Compile-time only: never called.
    const check = (session: PaymentSession): void => {
      session.on("statuschange", (change) => {
        expectTypeOf(change).toEqualTypeOf<PaymentStatusChangeEvent>();
      });
      session.on("expire", () => undefined);
      session.on("confirmresult", (result) => {
        expectTypeOf(result).toEqualTypeOf<ConfirmResult>();
      });
      session.on("error", (event) => {
        expectTypeOf(event).toEqualTypeOf<PaymentSessionErrorEvent>();
      });
      // @ts-expect-error `nextaction` is not built
      session.on("nextaction", () => undefined);
    };
    expectTypeOf(check).toBeFunction();
  });

  it("takes exactly one credential to start a session and to retrieve a payment", () => {
    expectTypeOf<SessionCredential>().toEqualTypeOf<
      { readonly clientSecret: string } | { readonly sdkAuthorization: string }
    >();
    expectTypeOf<OpenPurchase["retrievePayment"]>().parameter(0).toEqualTypeOf<SessionCredential>();
    expectTypeOf<PaymentSessionOptions>().toEqualTypeOf<
      SessionCredential & { readonly signal?: AbortSignal }
    >();
    // Compile-time only: never called.
    const check = (op: OpenPurchase): void => {
      void op.initPaymentSession({ clientSecret: "cs", signal: new AbortController().signal });
      // @ts-expect-error neither credential
      void op.initPaymentSession({});
    };
    expectTypeOf(check).toBeFunction();
  });

  it("is started with an sdkAuthorization only, and offers the card elements and no other", () => {
    expectTypeOf<keyof PaymentMethodSessionOptions>().toEqualTypeOf<
      "sdkAuthorization" | "signal"
    >();
    expectTypeOf<PaymentMethodSession["elements"]>().returns.toEqualTypeOf<TokenizationElements>();
    // Compile-time only: never called.
    const check = (elements: TokenizationElements): void => {
      elements.create("card");
      elements.create("cardCvc");
      // @ts-expect-error a payment-method session has no payment element
      elements.create("payment");
      // @ts-expect-error nor an address element
      elements.create("address", { mode: "billing" });
    };
    expectTypeOf(check).toBeFunction();
  });
});

describe("public element types", () => {
  it("update never accepts brand and is typed per element", () => {
    const check = (field: CardFieldElement, number: CardNumberElement, card: CardElement): void => {
      field.update({ placeholder: "x", disabled: undefined, autoAdvance: true });
      number.update({ showBrandIcon: false });
      card.update({ showBrandIcon: undefined });
      // @ts-expect-error `brand` cannot change
      field.update({ brand: "visa" });
      // @ts-expect-error `showBrandIcon` is not an option of the other split fields
      field.update({ showBrandIcon: false });
      // @ts-expect-error unknown key
      card.update({ bogus: 1 });
    };
    expectTypeOf(check).toBeFunction();
  });

  it("creates typed elements and exposes focus, blur and clear", () => {
    const check = (elements: Elements): void => {
      expectTypeOf(
        elements.create("cardNumber", { showBrandIcon: false }),
      ).toEqualTypeOf<CardNumberElement>();
      expectTypeOf(elements.create("card", { showBrandIcon: false })).toEqualTypeOf<CardElement>();
      // @ts-expect-error `showBrandIcon` is only for `card` and `cardNumber`
      elements.create("cardExpiry", { showBrandIcon: false });
    };
    expectTypeOf(check).toBeFunction();
    expectTypeOf<CardFieldElement["focus"]>().toEqualTypeOf<() => void>();
    expectTypeOf<CardFieldElement["blur"]>().toEqualTypeOf<() => void>();
    expectTypeOf<CardFieldElement["clear"]>().toEqualTypeOf<() => void>();
  });
});

describe("public address element types", () => {
  it("creates the address element and keeps its change payload free of values", () => {
    const check = (elements: Elements, address: AddressElement): void => {
      expectTypeOf(elements.create("address", { mode: "billing" })).toEqualTypeOf<AddressElement>();
      elements.create("address", { mode: "billing", defaultValues: { email: "a@b.co" } });
      // @ts-expect-error `mode` is required
      elements.create("address", {});
      // @ts-expect-error only billing exists
      elements.create("address", { mode: "shipping" });
      // @ts-expect-error card options do not apply
      elements.create("address", { mode: "billing", placeholder: "x" });
      address.update({ disabled: true, defaultValues: undefined });
      // @ts-expect-error `mode` is fixed at creation
      address.update({ mode: "billing" });
      address.on("change", (event) => {
        expectTypeOf(event).toEqualTypeOf<AddressElementChangeEvent>();
      });
    };
    expectTypeOf(check).toBeFunction();
    expectTypeOf<keyof AddressElementChangeEvent>().toEqualTypeOf<"complete" | "empty" | "error">();
    expectTypeOf<NonNullable<AddressElementChangeEvent["error"]>>().toEqualTypeOf<{
      readonly code: "field_required" | "field_invalid";
      readonly field: string;
      readonly message: string;
    }>();
    expectTypeOf<AddressElementOptions["mode"]>().toEqualTypeOf<"billing">();
  });
});

describe("public form types", () => {
  it("types the headless form methods and confirm fields", () => {
    expectTypeOf<PaymentSession["fetchFormSchema"]>().returns.resolves.toEqualTypeOf<FormSchema>();
    expectTypeOf<PaymentSession["validateForm"]>().returns.resolves.toEqualTypeOf<FormErrors>();
    expectTypeOf<NonNullable<ConfirmParams["fields"]>>().toEqualTypeOf<FormValues>();
    expectTypeOf<FormFieldError>().toEqualTypeOf<{
      readonly code: "field_required" | "field_invalid";
      readonly rule?: string;
      readonly message: string;
    }>();
    expectTypeOf<FormSchema["complete"]>().toEqualTypeOf<boolean>();
    expectTypeOf<FetchFormSchemaOptions>().toEqualTypeOf<{
      readonly billingCountry?: string;
      readonly savedPaymentMethodId?: string;
    }>();
    // @ts-expect-error a field has no value
    expectTypeOf<FormField>().toHaveProperty("value");
    expectTypeOf<FormField["rules"]>().toEqualTypeOf<readonly FormFieldRule[]>();
  });
});

describe("public payment element types", () => {
  it("never reports a value, brand or last4, and cannot update the layout", () => {
    expectTypeOf<keyof PaymentElementChangeEvent>().toEqualTypeOf<
      "complete" | "empty" | "selected" | "saveRequested" | "error"
    >();
    expectTypeOf<PaymentElementChangeEvent["selected"]>().toEqualTypeOf<{
      readonly type: string;
      readonly savedPaymentMethodId?: string;
    } | null>();
    expectTypeOf<keyof PaymentElementUpdateOptions>().toEqualTypeOf<
      Exclude<keyof PaymentElementOptions, "layout">
    >();
    expectTypeOf<NonNullable<PaymentElementOptions["wallets"]>>().toEqualTypeOf<WalletOptions>();
    expectTypeOf<
      NonNullable<PaymentElementUpdateOptions["wallets"]>
    >().toEqualTypeOf<WalletUpdateOptions>();
    expectTypeOf<PaymentElement["collapse"]>().toEqualTypeOf<() => void>();
    const check = (element: PaymentElement): void => {
      element.update({ readOnly: true, order: undefined, terms: "merchant-displayed" });
      // @ts-expect-error `layout` is fixed at creation
      element.update({ layout: "list" });
      // @ts-expect-error `hidden` would send acceptance for terms the merchant never showed
      element.update({ terms: "hidden" });
      // @ts-expect-error `wallets.confirmation` is fixed at creation
      element.update({ wallets: { confirmation: "manual" } });
      element.update({ wallets: { wallets: { apple_pay: "show" }, collect: { email: true } } });
      element.on("change", (event) => {
        expectTypeOf(event).toEqualTypeOf<PaymentElementChangeEvent>();
      });
      element.on("walletclick", (event) => {
        expectTypeOf(event).toEqualTypeOf<WalletClickEvent>();
      });
      element.on("walletcancel", (event) => {
        expectTypeOf(event).toEqualTypeOf<WalletCancelEvent>();
      });
      element.on("walletapprove", (event) => {
        expectTypeOf(event).toEqualTypeOf<WalletApproveEvent>();
      });
      element.on("walletsready", (event) => {
        expectTypeOf(event).toEqualTypeOf<WalletReadyEvent>();
      });
    };
    expectTypeOf(check).toBeFunction();
  });

  it("confirms with a saved method or with a method named by type", () => {
    expectTypeOf<NonNullable<ConfirmParams["paymentMethod"]>>().toEqualTypeOf<
      PaymentMethodInput | NewPaymentMethodInput
    >();
    expectTypeOf<NewPaymentMethodInput>().toEqualTypeOf<{
      readonly type: string;
      readonly save?: boolean;
    }>();
  });
});

describe("public express checkout types", () => {
  it("types the events without a customer value, and fixes `confirmation` at creation", () => {
    expectTypeOf<WalletClickEvent>().toEqualTypeOf<{
      readonly wallet: "google_pay" | "apple_pay" | "paypal";
    }>();
    expectTypeOf<WalletCancelEvent["reason"]>().toEqualTypeOf<"expired" | undefined>();
    expectTypeOf<keyof WalletApproveEvent>().toEqualTypeOf<"wallet" | "requested" | "confirm">();
    expectTypeOf<WalletApproveEvent["confirm"]>().toEqualTypeOf<() => Promise<ConfirmResult>>();
    expectTypeOf<WalletApproveEvent["requested"]>().toEqualTypeOf<{
      readonly email: boolean;
      readonly billingAddress: boolean;
      readonly shippingAddress: boolean;
    }>();
    expectTypeOf<NonNullable<WalletOptions["collect"]>>().toEqualTypeOf<{
      readonly email?: boolean;
      readonly billingAddress?: boolean;
      readonly shippingAddress?: boolean;
    }>();
    const check = (element: ExpressCheckoutElement): void => {
      element.on("click", (event) => {
        expectTypeOf(event).toEqualTypeOf<WalletClickEvent>();
      });
      element.on("cancel", (event) => {
        expectTypeOf(event).toEqualTypeOf<WalletCancelEvent>();
      });
      element.on("approve", (event) => {
        expectTypeOf(event).toEqualTypeOf<WalletApproveEvent>();
      });
      element.update({ collect: { email: true }, wallets: undefined });
      // @ts-expect-error `confirmation` is fixed at creation
      element.update({ confirmation: "manual" });
    };
    expectTypeOf(check).toBeFunction();
    expectTypeOf<keyof WalletUpdateOptions>().toEqualTypeOf<
      Exclude<keyof WalletOptions, "confirmation">
    >();
  });
});

describe("public payment-method session types", () => {
  it("has a snapshot of an id and a state only, and a result that is a token or an error", () => {
    expectTypeOf<keyof PaymentMethodSessionSnapshot>().toEqualTypeOf<"id" | "state">();
    expectTypeOf<
      PaymentMethodSession["getSnapshot"]
    >().returns.toEqualTypeOf<PaymentMethodSessionSnapshot>();
    expectTypeOf<
      PaymentMethodSession["tokenize"]
    >().returns.resolves.toEqualTypeOf<TokenizeResult>();
    expectTypeOf<TokenizeParams["consent"]>().toEqualTypeOf<"accepted" | undefined>();
    // Compile-time only: never called.
    const check = (result: TokenizeResult): void => {
      if (result.error === undefined) {
        expectTypeOf(result.paymentMethod.type).toEqualTypeOf<"card">();
        expectTypeOf(result.paymentMethod.storage).toEqualTypeOf<"persistent" | "volatile">();
      } else {
        expectTypeOf(result.paymentMethod).toEqualTypeOf<undefined>();
      }
    };
    expectTypeOf(check).toBeFunction();
  });

  it("is started with an sdkAuthorization only, and offers the card elements and no other", () => {
    expectTypeOf<keyof PaymentMethodSessionOptions>().toEqualTypeOf<
      "sdkAuthorization" | "signal"
    >();
    expectTypeOf<PaymentMethodSession["elements"]>().returns.toEqualTypeOf<TokenizationElements>();
    // Compile-time only: never called.
    const check = (elements: TokenizationElements): void => {
      elements.create("card");
      elements.create("cardCvc");
      // @ts-expect-error a payment-method session has no payment element
      elements.create("payment");
      // @ts-expect-error nor an address element
      elements.create("address", { mode: "billing" });
    };
    expectTypeOf(check).toBeFunction();
  });
});
