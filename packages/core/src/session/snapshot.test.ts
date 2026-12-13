// SessionSnapshot is the public snapshot type, not a copy of it.
import { expectTypeOf, it } from "vitest";

import type { PaymentSessionSnapshot } from "../public/payment-session.js";
import type { SessionSnapshot } from "./snapshot.js";

it("aliases the public snapshot type", () => {
  expectTypeOf<SessionSnapshot>().toEqualTypeOf<PaymentSessionSnapshot>();
});
