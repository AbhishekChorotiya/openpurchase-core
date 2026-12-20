// SessionSnapshot is the public snapshot type with each listed method's kind added, not a copy of it.
import { expectTypeOf, it } from "vitest";

import type { ListedMethod } from "../../domain/payment.js";
import type { PaymentSessionSnapshot } from "../../public/payment-session.js";
import type { SessionSnapshot } from "./snapshot.js";

it("is the public snapshot type with listed methods", () => {
  expectTypeOf<Omit<SessionSnapshot, "paymentMethods">>().toEqualTypeOf<
    Omit<PaymentSessionSnapshot, "paymentMethods">
  >();
  expectTypeOf<SessionSnapshot["paymentMethods"]>().toEqualTypeOf<readonly ListedMethod[]>();
});

it("is assignable to the public snapshot type", () => {
  expectTypeOf<SessionSnapshot>().toExtend<PaymentSessionSnapshot>();
});
