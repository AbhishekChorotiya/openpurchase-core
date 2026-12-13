// Type-level tests for the public session and element types (checked by `tsc`, run by vitest).
import { describe, expectTypeOf, it } from "vitest";

import type {
  AddressElement,
  AddressElementChangeEvent,
  AddressElementOptions,
  CardElement,
  CardFieldElement,
  CardNumberElement,
  ConfirmParams,
  Elements,
  FormErrors,
  FormField,
  FormFieldError,
  FormFieldRule,
  FormSchema,
  FormValues,
  GetFormSchemaOptions,
  PaymentSession,
  PaymentSessionSnapshot,
  PaymentStatus,
  PaymentStatusChange,
} from "@openpurchase/core/public";

describe("public session types", () => {
  it("types subscribe, getSnapshot and the events", () => {
    expectTypeOf<PaymentSession["subscribe"]>().toEqualTypeOf<
      (listener: () => void) => () => void
    >();
    expectTypeOf<PaymentSession["getSnapshot"]>().returns.toEqualTypeOf<PaymentSessionSnapshot>();
    expectTypeOf<PaymentStatusChange>().toEqualTypeOf<{
      readonly status: PaymentStatus;
      readonly previous: PaymentStatus;
    }>();
    // Compile-time only: never called.
    const check = (session: PaymentSession): void => {
      session.on("statuschange", (change) => {
        expectTypeOf(change).toEqualTypeOf<PaymentStatusChange>();
      });
      session.on("expire", () => undefined);
      // @ts-expect-error `error` is not an event
      session.on("error", () => undefined);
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
    expectTypeOf<PaymentSession["getFormSchema"]>().returns.resolves.toEqualTypeOf<FormSchema>();
    expectTypeOf<PaymentSession["validateForm"]>().returns.resolves.toEqualTypeOf<FormErrors>();
    expectTypeOf<NonNullable<ConfirmParams["fields"]>>().toEqualTypeOf<FormValues>();
    expectTypeOf<FormFieldError>().toEqualTypeOf<{
      readonly code: "field_required" | "field_invalid";
      readonly rule?: string;
      readonly message: string;
    }>();
    expectTypeOf<FormSchema["complete"]>().toEqualTypeOf<boolean>();
    expectTypeOf<GetFormSchemaOptions>().toEqualTypeOf<{
      readonly billingCountry?: string;
      readonly savedPaymentMethodId?: string;
    }>();
    // @ts-expect-error a field has no value
    expectTypeOf<FormField>().toHaveProperty("value");
    expectTypeOf<FormField["rules"]>().toEqualTypeOf<readonly FormFieldRule[]>();
  });
});
